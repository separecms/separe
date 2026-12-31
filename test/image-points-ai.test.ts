// TES-573: image points over HTTP and MCP: references in points block deleting the target and show as backlinks, GROQ
// dereferences them, get_schema tells agents the shape, and the `points` AI action proposes points from the image
// (a scripted stand-in model; no network) as a reviewable proposal, with the usual permission and option checks.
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

const dir = mkdtempSync(join(tmpdir(), 'separe-points-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-xyz'
const http = createHttpApp(app)
let cookie = ''
let csrf = ''
test.after(() => rmSync(dir, { recursive: true, force: true }))

async function call(method: string, path: string, opts: { body?: unknown; token?: string; raw?: BodyInit; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...opts.headers }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (cookie) { headers.cookie = cookie; headers['x-csrf-token'] = csrf }
  let body: BodyInit | undefined = opts.raw
  if (opts.body !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(opts.body) }
  const res = await http.request(`http://cms.test${path}`, { method, headers, body })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = undefined }
  return { status: res.status, json, text }
}

/** The scripted stand-in model: answers from a queue and records what it was sent. */
class StandIn implements LlmProvider {
  name = 'stand-in'
  model = 'stand-in-1'
  calls: LlmRequest[] = []
  queue: ((req: LlmRequest) => unknown)[] = []
  async complete(req: LlmRequest) {
    this.calls.push(req)
    const next = this.queue.shift()
    return { output: next ? next(req) : {}, usage: { inputTokens: 100, outputTokens: 20 }, model: this.model }
  }
}
const model = new StandIn()

let pid = ''
let readToken = ''
let assetId = ''
const act = (body: unknown, token?: string) => call('POST', `/p/${pid}/v1/agent/action/production`, { body, token })
const actions = (list: unknown[]) => call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: list } })

test('setup: a lookbook type with points to products, products, an uploaded photo', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-xyz', email: 'owner@test.dev', password: 'password1234', projectName: 'Points' } })
  assert.equal(s.status, 201)
  csrf = s.json.csrfToken
  pid = s.json.project.id
  const schema = { types: [
    { name: 'lookbook', type: 'document', fields: [
      { name: 'title', type: 'string' },
      { name: 'photo', type: 'image', options: { hotspot: true, points: { to: [{ type: 'product' }], max: 4 } }, fields: [{ name: 'alt', type: 'string' }] },
      { name: 'plain', type: 'image' },
    ] },
    { name: 'product', type: 'document', fields: [{ name: 'headline', type: 'string' }, { name: 'slug', type: 'slug' }] },
  ] }
  const put = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema } })
  assert.equal(put.status, 200, JSON.stringify(put.json))
  readToken = (await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 'reader', permissions: ['content:read', 'ai:use'] } })).json.secret
  assert.equal((await call('PATCH', `/v1/projects/${pid}/ai`, { body: { enabled: true } })).status, 200)
  agents(app).setProvider(model)
  const png = await sharp({ create: { width: 80, height: 60, channels: 3, background: '#c08040' } }).png().toBuffer()
  const up = await call('POST', `/p/${pid}/v1/assets/images/production?filename=look.png`, { raw: new Uint8Array(png), headers: { 'content-type': 'image/png' } })
  assert.equal(up.status, 201)
  assetId = up.json.document._id
  const r = await actions([
    { actionType: 'sanity.action.document.create', publishedId: 'shirt', attributes: { _type: 'product', headline: 'Linen shirt', slug: { current: 'linen-shirt' } } },
    { actionType: 'sanity.action.document.publish', publishedId: 'shirt' },
    { actionType: 'sanity.action.document.create', publishedId: 'hat', attributes: { _type: 'product', headline: 'Straw hat', slug: { current: 'straw-hat' } } },
    { actionType: 'sanity.action.document.publish', publishedId: 'hat' },
    { actionType: 'sanity.action.document.create', publishedId: 'look', attributes: { _type: 'lookbook', title: 'Summer', plain: assetId,
      photo: { asset: assetId, points: [{ x: 0.42, y: 0.31, ref: 'shirt', label: 'Linen shirt' }] } } },
    { actionType: 'sanity.action.document.publish', publishedId: 'look' },
  ])
  assert.equal(r.status, 200, JSON.stringify(r.json))
})

test('a referenced product cannot be deleted, its backlinks list the lookbook, GROQ dereferences points[].ref', async () => {
  const del = await actions([{ actionType: 'sanity.action.document.delete', publishedId: 'shirt' }])
  assert.equal(del.status, 409, JSON.stringify(del.json))
  assert.equal(del.json.error.code, 'reference_integrity')
  const bl = await call('GET', `/p/${pid}/v1/data/backlinks/production/shirt`)
  assert.equal(bl.status, 200, bl.text)
  assert.ok(JSON.stringify(bl.json).includes('"look"'), bl.text)
  const q = encodeURIComponent('*[_id == "look"][0]{"points": photo.points[]{x, y, label, "product": ref->headline, "slug": ref->slug.current}}')
  const res = await call('GET', `/p/${pid}/v1/data/query/production?query=${q}`)
  assert.equal(res.status, 200, res.text)
  assert.deepEqual(res.json.result.points, [{ x: 0.42, y: 0.31, label: 'Linen shirt', product: 'Linen shirt', slug: 'linen-shirt' }])
})

test('get_schema { type } gives agents the shape of the points', async () => {
  const token = (await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 'agent', permissions: ['content:read', 'content:write'] } })).json.secret
  assert.ok(token)
  const r = await call('POST', '/mcp', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_schema', arguments: { project: pid, type: 'lookbook' } } } })
  const text = JSON.stringify(r.json)
  assert.match(text, /points/)
  assert.match(text, /id of a product/)
})

test('the points action: the image goes to the model, its points are matched to products by keyword search and proposed', async () => {
  model.queue.push((req) => {
    assert.equal(req.images?.length, 1, 'the photo is sent')
    assert.match(req.input, /do not repeat them: \(42%, 31%\) Linen shirt/)
    const items = (req.jsonSchema as any).properties.points
    assert.equal(items.type, 'array')
    assert.equal(items.maxItems, 3, 'room for 3 more points (max 4)')
    return { points: [{ x: 0.7, y: 0.2, label: 'Straw hat', search: 'straw hat' }, { x: 0.5, y: 0.9, label: 'Sandals', search: '' }, { x: 2, y: 0.1, label: '', search: 'nothing matches this' }] }
  })
  const r = await act({ action: 'points', documentId: 'look', path: 'photo', dryRun: true })
  assert.equal(r.status, 200, r.text)
  assert.ok(r.json.proposalId, 'a proposal to review')
  const set = r.json.documents[0].patch.set['photo.points']
  assert.equal(set.length, 3, 'the existing point plus two (a point with neither a match nor a label is dropped)')
  assert.equal(set[0].ref._ref, 'shirt')
  assert.deepEqual({ x: set[1].x, y: set[1].y, label: set[1].label, ref: set[1].ref }, { x: 0.7, y: 0.2, label: 'Straw hat', ref: { _type: 'reference', _ref: 'hat' } })
  assert.equal(set[2].ref, undefined)
  assert.equal(set[2].label, 'Sandals')
  assert.match(r.json.changes[0].after, /2\. Straw hat at 70% × 20% → Straw hat/)
  assert.match(r.json.changes[0].before, /1\. Linen shirt at 42% × 31% → Linen shirt/)
  // Nothing is written before the person applies it.
  const before = await call('GET', `/p/${pid}/v1/data/info/production/look`)
  assert.equal(before.json.draft, null)
  const applied = await act({ apply: r.json.proposalId })
  assert.equal(applied.status, 200, applied.text)
  const after = await call('GET', `/p/${pid}/v1/data/info/production/look`)
  assert.equal(after.json.draft.photo.points.length, 3)
  assert.equal(after.json.draft.photo.points[1].ref._ref, 'hat')
})

test('the points action refuses a field without points, an image field at its maximum, and a caller without content:write', async () => {
  const off = await act({ action: 'points', documentId: 'look', path: 'plain', dryRun: true })
  assert.equal(off.status, 422)
  assert.equal(off.json.error.code, 'image_points_off')
  assert.ok(off.json.error.hint)
  await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'look', patch: { set: { 'photo.points': [0.1, 0.2, 0.3, 0.4].map((x) => ({ x, y: 0.5, label: `P${x}` })) } } }])
  const full = await act({ action: 'points', documentId: 'look', path: 'photo', dryRun: true })
  assert.equal(full.status, 422)
  assert.equal(full.json.error.code, 'too_many_image_points')
  const denied = await act({ action: 'points', documentId: 'look', path: 'photo', dryRun: true }, readToken)
  assert.equal(denied.status, 403)
  assert.equal(model.calls.length, 1, 'no model call for a refused request')
})
