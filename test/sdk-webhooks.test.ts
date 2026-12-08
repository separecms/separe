// TES-293: separe/webhooks — framework-neutral signature check and Request → tags helper.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { verifySepareSignature, readWebhook, webhookTags } from '../sdk/webhooks.js'
import * as nextRevalidate from '../sdk/next/revalidate.js'

const secret = 'whsec_test'
const sign = (body: string, t: number, s = secret) => `t=${t},v1=${createHmac('sha256', s).update(`${t}.${body}`).digest('hex')}`
const now = () => Math.floor(Date.now() / 1000)
const req = (body: string, sig: string | null, projectId: string | null = 'p1') =>
  new Request('https://site.test/api/revalidate', { method: 'POST', body, headers: { ...(sig ? { 'separe-signature': sig } : {}), ...(projectId ? { 'separe-project-id': projectId } : {}) } })

test('verifySepareSignature: valid, tampered, wrong secret, stale, future, rotation, garbage', async () => {
  const body = JSON.stringify({ _id: 'post-1', _type: 'post' })
  const t = now()
  assert.equal(await verifySepareSignature(body, sign(body, t), secret), true)
  assert.equal(await verifySepareSignature(new TextEncoder().encode(body), sign(body, t), secret), true, 'bytes')
  assert.equal(await verifySepareSignature(new TextEncoder().encode(body).buffer, sign(body, t), secret), true, 'ArrayBuffer')
  assert.equal(await verifySepareSignature(`${body} `, sign(body, t), secret), false, 'tampered body')
  assert.equal(await verifySepareSignature(body, sign(body, t), 'other'), false, 'wrong secret')
  assert.equal(await verifySepareSignature(body, sign(body, t - 301), secret, 300, t), false, 'stale')
  assert.equal(await verifySepareSignature(body, sign(body, t + 301), secret, 300, t), false, 'from the future') // a fixed clock: a second boundary during the test made it flaky
  assert.equal(await verifySepareSignature(body, sign(body, t - 299), secret, 300, t), true, 'inside the window')
  assert.equal(await verifySepareSignature(body, sign(body, t - 50), secret, 30, t), false, 'custom tolerance')
  assert.equal(await verifySepareSignature(body, sign(body, 1000), secret, 300, 1100), true, 'injected clock')
  // Secret rotation: the header carries one v1 per secret; any match passes.
  const both = `${sign(body, t, 'old')},v1=${sign(body, t).split('v1=')[1]}`
  assert.equal(await verifySepareSignature(body, both, secret), true, 'rotation')
  for (const bad of [null, '', 'garbage', `t=${t}`, `v1=${'0'.repeat(64)}`, `t=abc,v1=00`]) assert.equal(await verifySepareSignature(body, bad, secret), false, String(bad))
  assert.equal(await verifySepareSignature(body, sign(body, t), ''), false, 'no secret')
})

test('readWebhook: tags for a valid delivery, typed error responses otherwise', async () => {
  const body = JSON.stringify({ _id: 'drafts.post-1', _type: 'post', urls: ['/blog/a'] })
  const ok = await readWebhook(req(body, sign(body, now())), secret)
  assert.equal(ok.ok, true)
  if (ok.ok) {
    assert.deepEqual(ok.tags, ['separe:p1:untyped', 'separe:p1:type:post', 'separe:p1:doc:post-1', 'separe:p1:routes'])
    assert.equal(ok.projectId, 'p1')
    assert.equal(ok.body._id, 'drafts.post-1')
  }

  const bad = await readWebhook(req(body, sign(body, now(), 'other')), secret)
  assert.equal(bad.ok, false)
  if (!bad.ok) {
    assert.equal(bad.status, 401)
    assert.equal(bad.code, 'invalid_signature')
    assert.equal(bad.response.status, 401)
    const json = await bad.response.json()
    assert.equal(json.error.code, 'invalid_signature')
    assert.ok(json.error.hint)
  }

  const stale = await readWebhook(req(body, sign(body, now() - 600)), secret)
  assert.equal(!stale.ok && stale.code, 'invalid_signature')

  const missing = await readWebhook(req(body, sign(body, now())), undefined)
  assert.equal(!missing.ok && missing.status, 500)
  assert.equal(!missing.ok && missing.code, 'missing_secret')

  const notJson = 'not json'
  const nj = await readWebhook(req(notJson, sign(notJson, now())), secret)
  assert.equal(!nj.ok && nj.code, 'invalid_json')

  // R-07: tags need the project; the option wins over the header, a missing or malformed id is an error.
  const pinned = await readWebhook(req(body, sign(body, now()), 'p9'), { secret, projectId: 'p2' })
  assert.ok(pinned.ok && pinned.tags.every((t) => t.startsWith('separe:p2:')), JSON.stringify(pinned))
  for (const pid of [null, 'a:b']) {
    const none = await readWebhook(req(body, sign(body, now()), pid), secret)
    assert.equal(!none.ok && none.code, 'missing_project_id', String(pid))
    assert.equal(!none.ok && none.status, 400)
  }

  // Options: a secret function, a tag prefix and extra tags.
  const custom = await readWebhook(req(body, sign(body, now()), null), { secret: () => secret, tagPrefix: 'site', tags: (b) => [`slug:${b._id}`] })
  assert.ok(custom.ok)
  if (custom.ok) assert.deepEqual(custom.tags, ['site:untyped', 'site:type:post', 'site:doc:post-1', 'site:routes', 'slug:drafts.post-1'])
})

test('webhookTags: dictionary and redirect documents, bodies without fields', () => {
  const p = 'separe:p1'
  assert.deepEqual(webhookTags({ _type: 'separe.dictionary', _id: 'separe.dictionary.en' }, p), [`${p}:untyped`, `${p}:type:separe.dictionary`, `${p}:doc:separe.dictionary.en`, `${p}:dictionary`])
  assert.deepEqual(webhookTags({ _type: 'separe.redirects' }, p), [`${p}:untyped`, `${p}:type:separe.redirects`, `${p}:redirects`, `${p}:routes`])
  assert.deepEqual(webhookTags(null, p), [`${p}:untyped`])
  assert.deepEqual(webhookTags({}, p), [`${p}:untyped`])
  assert.throws(() => (webhookTags as any)({}), /prefix/)
})

test('separe/next/revalidate exports the Next handler only; the webhook helpers are separe/webhooks (TES-517)', () => {
  assert.deepEqual(Object.keys(nextRevalidate).sort(), ['POST', 'createRevalidateHandler'])
})

test('the framework-neutral modules import no framework', () => {
  for (const f of ['sdk/webhooks.js', 'sdk/preview.js', 'sdk/live.js']) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')
    const imports = [...src.matchAll(/(?:from\s+|import\s*\()\s*['"]([^'"]+)['"]/g)].map((m) => m[1])
    assert.deepEqual(imports.filter((i) => !i.startsWith('./')), [], f)
  }
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  for (const e of ['./webhooks', './preview', './live']) assert.ok(pkg.exports[e]?.types && pkg.exports[e]?.default, e)
})
