// TES-549, TES-892: tags and the focal point of an image from AI (describeImage), and AI tags for new uploads
// (settings.media.aiTags, src/media/ai-tags.ts). A stand-in model answers; nothing calls a real provider.
import { test, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { aiTags } from '../src/media/ai-tags.ts'
import type { LlmProvider, LlmRequest } from '../src/ai/provider.ts'
import type { Permission } from '../src/store/types.ts'

type Any = any // eslint-disable-line @typescript-eslint/no-explicit-any
const h = await securityHarness({})
const { app, call, pid } = h
after(() => h.cleanup())

let answer: (req: LlmRequest) => unknown = () => ({ __tags: ['harbour'] })
let calls: LlmRequest[] = []
agents(app).setProvider({ name: 'fake', model: 'fake-vision', canSeeImages: true, complete: async (req: LlmRequest) => { calls.push(req); return { output: answer(req), model: 'fake-vision', usage: { inputTokens: 1, outputTokens: 1 } } } } as LlmProvider)
beforeEach(() => { calls = []; answer = () => ({ __tags: ['harbour'] }) })

await call('PATCH', `/v1/projects/${pid}/ai`, { body: { enabled: true } })
const token = (permissions: Permission[]) => app.admin.createToken({ projectId: pid, label: permissions.join(' '), permissions }).secret
const uploader = token(['content:read', 'assets:write', 'ai:use'])
const editor = token(['content:read', 'content:write', 'assets:write', 'ai:use'])
const auth = (t: string) => ({ token: t })
let n = 0
async function upload(t = uploader, ds = 'production'): Promise<string> {
  const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: ++n, g: 40, b: 200 } } }).png().toBuffer()
  const r = await call('POST', `/p/${pid}/v1/assets/images/${ds}?filename=${n}.png`, { token: t, headers: { 'content-type': 'image/png' }, raw: new Uint8Array(png) })
  assert.equal(r.status, 201, r.text)
  return r.json.document._id
}
const settings = (aiTags_: unknown) => app.admin.updateProject(pid, { settings: { media: { aiTags: aiTags_ } } } as Any)
const run = (at = Date.now()) => aiTags(app).run(at)
const asset = async (id: string, t = editor) => (await call('GET', `/p/${pid}/v1/assets/production/${id}`, auth(t))).json.asset
const describe = (body: Any, t = editor) => call('POST', `/p/${pid}/v1/agent/action/production`, { ...auth(t), body: { action: 'describeImage', dryRun: true, ...body } })
const rows = () => (app.admin.db as Any).prepare('SELECT asset_id, status, attempts, next_attempt_at FROM asset_ai_tags WHERE project_id = ?').all(pid) as Any[]

test('describeImage proposes clean new tags and a focal point inside the image, and writes nothing', async () => {
  const id = await upload()
  await call('PATCH', `/p/${pid}/v1/assets/production/${id}`, { ...auth(editor), body: { tags: ['Boats'] } })
  answer = () => ({ __tags: ['Harbour', '#boats', 'harbour', 'blue sky', '12', 'x'.repeat(60), 'more', 'přístav'], __hotspot: { x: 0.9, y: 0.4, width: 0.8, height: 0.01 } })
  const r = await describe({ assetId: id, paths: ['tags', 'hotspot'] })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.deepEqual(r.json.suggestion, { assetId: id, tags: ['harbour', 'blue sky', 'more', 'přístav'], hotspot: { x: 0.9, y: 0.4, width: 0.2, height: 0.05 } })
  assert.match(calls[0].input, /none the image has already \(boats\)/)
  assert.match(calls[0].input, /do not guess names of people/)
  assert.deepEqual((await asset(id)).tags, ['Boats'])
  answer = () => ({ __hotspot: { x: 'left' } })
  const bad = await describe({ assetId: id, paths: ['hotspot'] })
  assert.deepEqual([bad.status, bad.json.error.code], [502, 'agent_output_invalid'])
  settings({ max: 2 })
  answer = () => ({ __tags: ['a', 'b', 'c'] })
  assert.deepEqual((await describe({ assetId: id, paths: ['tags'] })).json.suggestion.tags, ['a', 'b'])
  assert.equal((await describe({ assetId: id, paths: ['tags'] }, uploader)).status, 403, 'the action itself still needs content:write')
})

test('off by default: an upload is not sent; "suggest" keeps the tags for an editor, who adds or dismisses them', async () => {
  settings(null)
  await upload(); await run()
  assert.equal(calls.length, 0)
  settings({ onUpload: 'suggest' })
  answer = () => ({ __tags: ['meadow', 'flowers', 'sky'] })
  const id = await upload()
  assert.deepEqual(await run(), { tagged: 1 })
  assert.deepEqual((await asset(id)).suggestedTags, ['meadow', 'flowers', 'sky'])
  assert.deepEqual((await asset(id)).tags, [])
  // The library lists them, and only the library: the document of the asset, which a website may read, has none.
  const list = (await call('GET', `/p/${pid}/v1/assets/production?suggested=1`, auth(editor))).json
  assert.deepEqual([list.assets.map((a: Any) => a._id), list.facets.suggestedTags], [[id], 1])
  assert.ok(!JSON.stringify((await call('GET', `/p/${pid}/v1/data/doc/production/${id}`, auth(editor))).json).includes('meadow'))
  // Adding one takes it out of the suggestion; the rest is dismissed.
  await call('PATCH', `/p/${pid}/v1/assets/production/${id}`, { ...auth(editor), body: { tags: ['Meadow'] } })
  assert.deepEqual((await asset(id)).suggestedTags, ['flowers', 'sky'])
  const url = `/p/${pid}/v1/assets/production/${id}/suggested-tags`
  assert.equal((await call('DELETE', url, auth(token(['content:read'])))).status, 403, 'denied without assets:write')
  assert.deepEqual((await call('DELETE', `${url}?tags=sky`, auth(editor))).json, { id, suggestedTags: ['flowers'] })
  assert.deepEqual((await call('DELETE', url, auth(editor))).json, { id, suggestedTags: [] })
  assert.equal((await asset(id)).suggestedTags, undefined)
  assert.equal(calls.length, 1, 'an edit of the image starts nothing')
})

test('"apply" adds the tags; images AI made, and uploads of someone who may not use AI, are left alone', async () => {
  settings({ onUpload: 'apply' })
  const id = await upload()
  const noAi = await upload(token(['content:read', 'assets:write']))
  await run()
  assert.deepEqual((await asset(id)).tags, ['harbour'])
  assert.equal((await asset(id)).suggestedTags, undefined)
  assert.deepEqual((await asset(noAi)).tags, [])
  assert.equal(calls.length, 1)
  assert.ok(!rows().some((r) => r.asset_id === noAi), 'refused for good: nothing waits')
  // A token revoked before the job runs.
  const t = app.admin.createToken({ projectId: pid, label: 'gone', permissions: ['content:read', 'assets:write', 'ai:use'] })
  const late = await upload(t.secret)
  app.admin.deleteToken(pid, t.token.id)
  await run()
  assert.deepEqual((await asset(late)).tags, [])
  assert.equal(calls.length, 1)
})

test('private datasets are not sent until the project allows it; a deleted image leaves nothing behind', async () => {
  settings({ onUpload: 'suggest' })
  app.admin.createDataset(pid, 'vault', 'private')
  await upload(uploader, 'vault'); await run()
  assert.equal(calls.length, 0)
  const id = await upload(); await run()
  assert.ok(rows().some((r) => r.asset_id === id))
  assert.equal((await call('DELETE', `/p/${pid}/v1/assets/production/${id}`, auth(editor))).status, 200)
  assert.ok(!rows().some((r) => r.asset_id === id))
})

test('over the daily limit and the rate of background calls images wait without failing; a failing model is tried again', async () => {
  ;(app.admin.db as Any).prepare('DELETE FROM asset_ai_tags').run()
  settings({ onUpload: 'suggest', perDay: 2 })
  const ids = [await upload(), await upload(), await upload()]
  assert.deepEqual(await run(), { tagged: 2 })
  const wait = rows().filter((r) => r.status === 'waiting')
  assert.deepEqual([wait.length, wait[0].attempts], [1, 0])
  assert.ok(wait[0].next_attempt_at > new Date(Date.parse(new Date().toISOString().slice(0, 10)) + 86_400_000).toISOString())
  assert.deepEqual(await run(Date.now() + 86_400_000 + 120_000), { tagged: 1 })
  assert.equal(ids.length, 3)

  settings({ onUpload: 'suggest', perDay: 0 })
  answer = () => { throw new Error('the model is down') }
  const id = await upload()
  await run()
  const row = () => rows().find((r) => r.asset_id === id)
  assert.deepEqual([row().status, row().attempts], ['waiting', 1])
  const limit = agents(app).jobActionLimit
  agents(app).jobActionLimit = 1 // used up by the first try
  try { await run(Date.now() + 61_000); assert.equal(row().attempts, 1, 'the rate limit counts no attempt') } finally { agents(app).jobActionLimit = limit }
  await run(Date.now() + 1_000_000); await run(Date.now() + 10_000_000)
  assert.equal(row(), undefined, 'given up after the last try')
})

test('settings.media.aiTags is validated', async () => {
  for (const bad of [{ onUpload: 'yes' }, { max: 0 }, { max: 16 }, { perDay: -1 }, { other: 1 }]) {
    const r = await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { media: { aiTags: bad } } } })
    assert.deepEqual([r.status, r.json.error.code], [400, 'invalid_media_settings'], JSON.stringify(bad))
  }
})
