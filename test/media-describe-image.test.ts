// TES-837: the describeImage agent action proposes a title and a description for an image asset from the image (the
// vision path of altText), as a suggestion only. The same action on POST …/agent/action and the run_agent_action MCP
// tool; it needs ai:use (and content:write like every agent action) and refuses files that are not images. A scripted
// stand-in model answers; nothing calls a real provider.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { agents } from '../src/agent/index.ts'
import type { LlmProvider, LlmRequest } from '../src/ai/provider.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-describe-image-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-xyz'
const http = createHttpApp(app)
let cookie = ''
let csrf = ''
test.after(() => rmSync(dir, { recursive: true, force: true }))

interface Res { status: number; json: any }
async function call(method: string, path: string, opts: { body?: unknown; token?: string; raw?: Uint8Array; headers?: Record<string, string> } = {}): Promise<Res> {
  const headers: Record<string, string> = { ...opts.headers }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (cookie) { headers.cookie = cookie; headers['x-csrf-token'] = csrf }
  let body: BodyInit | undefined = opts.raw as BodyInit | undefined
  if (opts.body !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(opts.body) }
  const res = await http.request(`http://cms.test${path}`, { method, headers, body })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = undefined }
  return { status: res.status, json }
}
const rpc = async (token: string, method: string, params?: unknown) => (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method, params } })).json

/** The stand-in model: answers each call from the queue and records what it was sent. */
class Scripted implements LlmProvider {
  name = 'scripted'
  model = 'scripted-vision-1'
  calls: LlmRequest[] = []
  queue: ((req: LlmRequest) => unknown)[] = []
  async complete(req: LlmRequest) {
    this.calls.push(req)
    const next = this.queue.shift()
    if (!next) throw new Error('the scripted model has no answer queued')
    return { output: next(req), usage: { inputTokens: 900, outputTokens: 30 }, model: this.model }
  }
}
const model = new Scripted()

let pid = ''
let imageId = ''
let fileId = ''
let aiToken = ''
let noAiToken = ''

test('setup: a project with AI on, an image, a PDF, a token with ai:use and one without', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-xyz', email: 'owner@test.dev', password: 'password1234', projectName: 'Describe' } })
  assert.equal(s.status, 201)
  csrf = s.json.csrfToken
  pid = s.json.project.id
  agents(app).setProvider(model)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/ai`, { body: { enabled: true } })).status, 200)
  const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#2b3fd8' } }).png().toBuffer()
  const img = await call('POST', `/p/${pid}/v1/assets/images/production?filename=boats.png`, { raw: new Uint8Array(png), headers: { 'content-type': 'image/png' } })
  assert.equal(img.status, 201)
  imageId = img.json.document._id
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n')
  const file = await call('POST', `/p/${pid}/v1/assets/files/production?filename=brochure.pdf`, { raw: new Uint8Array(pdf), headers: { 'content-type': 'application/pdf' } })
  assert.equal(file.status, 201)
  fileId = file.json.document._id
  const token = async (label: string, permissions: string[]) => (await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label, permissions } })).json.secret as string
  aiToken = await token('describer', ['content:read', 'content:write', 'assets:write', 'ai:use'])
  noAiToken = await token('no ai', ['content:read', 'content:write', 'assets:write'])
})

test('describeImage: the image goes to the model; a title and a description come back as a suggestion, nothing is written', async () => {
  model.queue.push((req) => {
    assert.equal(req.images?.length, 1)
    assert.equal(req.images![0].mediaType, 'image/jpeg')
    assert.deepEqual(Object.keys((req.jsonSchema as any).properties).sort(), ['__description', '__title'])
    assert.match(req.input, /a title: a short name/)
    return { __title: ' Fishing boats ', __description: 'Fishing boats moored in a small harbour under a blue sky.' }
  })
  const r = await call('POST', `/p/${pid}/v1/agent/action/production`, { body: { action: 'describeImage', assetId: imageId, dryRun: true } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.deepEqual(r.json.suggestion, { assetId: imageId, title: 'Fishing boats', description: 'Fishing boats moored in a small harbour under a blue sky.' })
  assert.equal(r.json.dryRun, true)
  assert.deepEqual(r.json.documents, [])
  assert.equal(r.json.proposalId, undefined)
  // Nothing on the asset changed (also without dryRun: it is a suggestion either way).
  model.queue.push(() => ({ __title: 'Boats' }))
  const only = await call('POST', `/p/${pid}/v1/agent/action/production`, { body: { action: 'describeImage', assetId: imageId, paths: ['title'] } })
  assert.equal(only.status, 200, JSON.stringify(only.json))
  assert.deepEqual(Object.keys((model.calls.at(-1)!.jsonSchema as any).properties), ['__title'], 'paths asks for the title only')
  assert.deepEqual(only.json.suggestion, { assetId: imageId, title: 'Boats' })
  const asset = (await call('GET', `/p/${pid}/v1/assets/production/${imageId}`)).json.asset
  assert.ok(!asset.title && !asset.description, 'the asset is unchanged')
})

test('describeImage refuses what it cannot describe, with a hint, before the model is called', async () => {
  const before = model.calls.length
  const bad = async (body: object) => call('POST', `/p/${pid}/v1/agent/action/production`, { body: { action: 'describeImage', dryRun: true, ...body } })
  const noAsset = await bad({})
  assert.deepEqual([noAsset.status, noAsset.json.error.code], [400, 'bad_request'])
  assert.ok(noAsset.json.error.hint)
  const path = await bad({ assetId: imageId, paths: ['altText'] })
  assert.deepEqual([path.status, path.json.error.code], [400, 'bad_request'])
  assert.match(path.json.error.hint, /title/)
  const pdf = await bad({ assetId: fileId })
  assert.deepEqual([pdf.status, pdf.json.error.code], [422, 'not_an_image'])
  assert.ok(pdf.json.error.hint)
  const gone = await bad({ assetId: 'image-nope' })
  assert.equal(gone.status, 404)
  // An answer without a usable value is an error, not an empty suggestion.
  model.queue.push(() => ({ __title: '   ' }))
  const empty = await bad({ assetId: imageId, paths: ['title'] })
  assert.deepEqual([empty.status, empty.json.error.code], [502, 'agent_output_invalid'])
  assert.equal(model.calls.length, before + 1, 'only the last request reached the model')
})

test('MCP run_agent_action runs describeImage for a token with ai:use', async () => {
  const tools = (await rpc(aiToken, 'tools/list')).result.tools
  const tool = tools.find((t: any) => t.name === 'run_agent_action')
  assert.ok(tool.inputSchema.properties.action.enum.includes('describeImage'))
  assert.match(tool.description, /describeImage: \{assetId/)
  model.queue.push(() => ({ __title: 'Harbour', __description: 'A harbour.' }))
  const r = await rpc(aiToken, 'tools/call', { name: 'run_agent_action', arguments: { action: 'describeImage', assetId: imageId, dryRun: true } })
  assert.equal(r.result.isError, false, r.result.content[0].text)
  assert.deepEqual(r.result.structuredContent.suggestion, { assetId: imageId, title: 'Harbour', description: 'A harbour.' })
})

test('denied: a token without ai:use gets 403 ai_forbidden over HTTP, and MCP does not list the tool', async () => {
  const before = model.calls.length
  const r = await call('POST', `/p/${pid}/v1/agent/action/production`, { token: noAiToken, body: { action: 'describeImage', assetId: imageId, dryRun: true } })
  assert.deepEqual([r.status, r.json.error.code, r.json.error.details.required], [403, 'ai_forbidden', 'ai:use'])
  assert.ok(r.json.error.hint)
  assert.ok(!(await rpc(noAiToken, 'tools/list')).result.tools.some((t: any) => t.name === 'run_agent_action'))
  // A token without content:write is refused like every agent action.
  const reader = (await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 'reader', permissions: ['content:read', 'ai:use'] } })).json.secret
  const read = await call('POST', `/p/${pid}/v1/agent/action/production`, { token: reader, body: { action: 'describeImage', assetId: imageId, dryRun: true } })
  assert.equal(read.status, 403)
  assert.equal(model.calls.length, before, 'no model call for a refused request')
})
