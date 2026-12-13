// TES-589: signed incoming hooks. The signing secret (shown once, rotatable, never read back), every scheme's header
// convention, the timestamp window, replays, constant-time comparison inputs (wrong lengths, encodings), and the denial
// paths of the hook-secret routes and the MCP tool.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-automation-secrets-0123'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { securityHarness } from './security-helpers.ts'
import { verifySignature, signatureIssues, type SignatureConfig } from '../src/automations/signature.ts'
import { validateDefinition } from '../src/automations/definition/validate.ts'
import './all-modules.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const { call, pid } = h
const A = `/v1/projects/${pid}`
const writeTok = await h.token(['content:read', 'automations:read', 'automations:write']) // TES-816: enabling needs what the steps do (content:read)
const readTok = await h.token(['automations:read'])
const contentTok = await h.token(['content:read', 'content:write'])

const hmacHex = (key: string | Buffer, text: string) => createHmac('sha256', key).update(text).digest('hex')
const hmacB64 = (key: string | Buffer, text: string) => createHmac('sha256', key).update(text).digest('base64')
const now = () => Math.floor(Date.now() / 1000)

const def = (id: string, signature: Record<string, unknown>) => ({ id, title: id, trigger: { type: 'incoming', signature }, steps: [{ id: 'echo', type: 'transform', with: { value: { expr: '$trigger.input' } } }] })
async function enable(id: string, signature: Record<string, unknown>) {
  const saved = await call('PUT', `${A}/automations/${id}`, { token: writeTok, body: { definition: def(id, signature) } })
  assert.equal(saved.status, 200, saved.text)
  const en = await call('PATCH', `${A}/automations/${id}`, { body: { enabled: true }, token: writeTok })
  assert.equal(en.status, 200, en.text)
  return { url: `/p/${pid}/v1/automations/${id}/hooks/${en.json.incoming.key}`, secret: en.json.incoming.signingSecret as string, json: en.json }
}
const post = (url: string, raw: string, headers: Record<string, string>) => call('POST', url, { anonymous: true, raw, headers: { 'content-type': 'application/json', ...headers } })

test('the secret is created on enable, shown once, never read back; GitHub signatures are checked over the raw body', async () => {
  const { url, secret, json } = await enable('gh', { scheme: 'github' })
  assert.ok(secret && secret.length >= 32, 'a new secret on the first enable')
  assert.deepEqual(json.incoming.signature, { scheme: 'github', header: 'x-hub-signature-256', secretSet: true })
  const got = await call('GET', `${A}/automations/gh`, { token: readTok })
  assert.equal(got.json.incoming.signingSecret, undefined)
  assert.ok(!got.text.includes(secret), 'reads never contain the secret')
  assert.deepEqual(got.json.incoming.signature, { scheme: 'github', header: 'x-hub-signature-256', secretSet: true })

  const body = '{"action":"opened","n":1}'
  const ok = await post(url, body, { 'x-hub-signature-256': `sha256=${hmacHex(secret, body)}` })
  assert.equal(ok.status, 202, ok.text)
  // The same signature again: a replay (or the sender's retry) starts nothing.
  const again = await post(url, body, { 'x-hub-signature-256': `sha256=${hmacHex(secret, body)}` })
  assert.equal(again.status, 200)
  assert.deepEqual([again.json.duplicate, again.json.runId], [true, ok.json.runId])
  // Rewriting the header (upper-case hex) is still the same request: no second run.
  const upper = await post(url, body, { 'x-hub-signature-256': `sha256=${hmacHex(secret, body).toUpperCase()}` })
  assert.deepEqual([upper.status, upper.json.duplicate], [200, true])
  assert.equal(h.app.admin.db.prepare('SELECT COUNT(*) AS n FROM automation_runs WHERE automation_id = ? AND dry_run = 0').get('gh')!.n, 1)
  // The body is signed byte for byte: the same JSON with other whitespace does not match.
  const spaced = await post(url, '{"action": "opened","n":1}', { 'x-hub-signature-256': `sha256=${hmacHex(secret, body)}` })
  assert.deepEqual([spaced.status, spaced.json.error.code], [401, 'hook_signature_invalid'])
  assert.ok(spaced.json.error.hint)
  for (const [hdr, code] of [[{}, 'hook_signature_missing'], [{ 'x-hub-signature-256': 'md5=abc' }, 'hook_signature_missing'], [{ 'x-hub-signature-256': 'sha256=zz' }, 'hook_signature_invalid'],
    [{ 'x-hub-signature-256': `sha256=${hmacHex(secret, body).slice(0, 40)}` }, 'hook_signature_invalid'], [{ 'x-hub-signature-256': `sha256=${hmacHex('wrong-secret-0123456789', body)}` }, 'hook_signature_invalid']] as const) {
    const r = await post(url, body, hdr as Record<string, string>)
    assert.deepEqual([r.status, r.json.error.code], [401, code], JSON.stringify(hdr))
  }
  // A wrong URL key still gets the generic 404 before any signature check.
  const miss = await post(url.replace(/hooks\/.+$/, 'hooks/nope'), body, { 'x-hub-signature-256': `sha256=${hmacHex(secret, body)}` })
  assert.equal(miss.status, 404)
  assert.equal(miss.text, '{"error":{"code":"not_found","message":"Not found","hint":"Check the hook URL: a rotated key, a disabled automation or one without an incoming trigger answers 404"}}')
})

test('rotation: a new or the sender\'s secret is returned once; the old one stops working; clear refuses every request', async () => {
  const { url, secret } = await enable('shop', { scheme: 'shopify' })
  const body = JSON.stringify({ id: 42, title: 'Mug' })
  assert.equal((await post(url, body, { 'x-shopify-hmac-sha256': hmacB64(secret, body) })).status, 202)
  const given = 'shpss_0123456789abcdef0123'
  const set = await call('POST', `${A}/automations/shop/hook-secret`, { token: writeTok, body: { secret: given } })
  assert.equal(set.status, 200, set.text)
  assert.deepEqual(set.json.signing, { secretSet: true, secret: given, scheme: 'shopify', header: 'x-shopify-hmac-sha256' })
  const body2 = JSON.stringify({ id: 43 })
  assert.equal((await post(url, body2, { 'x-shopify-hmac-sha256': hmacB64(secret, body2) })).json.error.code, 'hook_signature_invalid', 'the old secret stopped working')
  assert.equal((await post(url, body2, { 'x-shopify-hmac-sha256': hmacB64(given, body2) })).status, 202)
  const fresh = await call('POST', `${A}/automations/shop/hook-secret`, { token: writeTok, body: {} })
  assert.ok(fresh.json.signing.secret.length >= 32 && fresh.json.signing.secret !== given)
  assert.equal((await call('POST', `${A}/automations/shop/hook-secret`, { token: writeTok, body: { secret: 'short' } })).json.error.code, 'invalid_hook_secret')
  const cleared = await call('DELETE', `${A}/automations/shop/hook-secret`, { token: writeTok })
  assert.equal(cleared.json.signing.secretSet, false)
  const refused = await post(url, body2, { 'x-shopify-hmac-sha256': hmacB64(given, body2) })
  assert.deepEqual([refused.status, refused.json.error.code], [401, 'hook_signature_unverifiable'])
  // Audit entries, never the secret.
  const audit = JSON.stringify(h.app.admin.db.prepare("SELECT * FROM audit_log WHERE action LIKE 'automation.hook_secret%'").all())
  assert.ok(audit.includes('automation.hook_secret_set') && audit.includes('automation.hook_secret_cleared'))
  assert.ok(!audit.includes(given) && !audit.includes(fresh.json.signing.secret))
})

test('denials: the hook-secret routes need automations:write in this project; no incoming trigger is a 409', async () => {
  for (const token of [readTok, contentTok]) {
    assert.equal((await call('POST', `${A}/automations/gh/hook-secret`, { token, body: {} })).status, 403)
    assert.equal((await call('DELETE', `${A}/automations/gh/hook-secret`, { token })).status, 403)
  }
  assert.equal((await call('POST', `${A}/automations/gh/hook-secret`, { anonymous: true, body: {} })).status, 401)
  await call('PUT', `${A}/automations/plain`, { token: writeTok, body: { definition: { id: 'plain', title: 'p', trigger: { type: 'manual' }, steps: [{ id: 's', type: 'stop' }] } } })
  assert.equal((await call('POST', `${A}/automations/plain/hook-secret`, { token: writeTok, body: {} })).json.error.code, 'no_incoming_hook')
  const other = (await call('POST', '/v1/projects', { body: { name: 'Sig other' } })).json.project
  const otherTok = await h.token(['automations:read', 'automations:write'], {}, other.id)
  assert.ok([403, 404].includes((await call('POST', `${A}/automations/gh/hook-secret`, { token: otherTok, body: {} })).status))
})

test('MCP: rotate_automation_hook_key { signingSecret } sets, makes and clears the secret, with confirm', async () => {
  await enable('mcp-sig', { scheme: 'separe' })
  const mcp = async (args: Record<string, unknown>) => {
    const r = await call('POST', '/mcp?toolsets=all', { token: writeTok, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'rotate_automation_hook_key', arguments: args } } })
    const text = r.json.result?.content?.[0]?.text ?? JSON.stringify(r.json.error)
    return { isError: !!r.json.result?.isError || !!r.json.error, data: JSON.parse(text) }
  }
  const unconfirmed = await mcp({ id: 'mcp-sig', signingSecret: true })
  assert.equal(unconfirmed.isError, true)
  const made = await mcp({ id: 'mcp-sig', signingSecret: true, confirm: true })
  assert.equal(made.isError, false, JSON.stringify(made.data))
  assert.equal(made.data.signing.scheme, 'separe')
  assert.ok(made.data.signing.secret)
  const set = await mcp({ id: 'mcp-sig', signingSecret: true, secret: 'given-secret-0123456789', confirm: true })
  assert.equal(set.data.signing.secret, 'given-secret-0123456789')
  const cleared = await mcp({ id: 'mcp-sig', signingSecret: true, clear: true, confirm: true })
  assert.equal(cleared.data.signing.secretSet, false)
})

test('timestamped schemes over HTTP: Separe, Stripe and Standard Webhooks; old timestamps are refused', async () => {
  const sep = await enable('sep', { scheme: 'separe', toleranceSeconds: 60 })
  const body = '{"event":"published"}'
  const t = now()
  assert.equal((await post(sep.url, body, { 'separe-signature': `t=${t},v1=${hmacHex(sep.secret, `${t}.${body}`)}` })).status, 202)
  const old = t - 120
  const expired = await post(sep.url, body, { 'separe-signature': `t=${old},v1=${hmacHex(sep.secret, `${old}.${body}`)}` })
  assert.deepEqual([expired.status, expired.json.error.code], [401, 'hook_signature_expired'])
  // Rotating senders send two v1 signatures; one matching is enough.
  const t2 = now() + 1
  assert.equal((await post(sep.url, body, { 'separe-signature': `t=${t2},v1=${'0'.repeat(64)},v1=${hmacHex(sep.secret, `${t2}.${body}`)}` })).status, 202)

  const std = await enable('std', { scheme: 'standard' })
  assert.match(std.secret, /^whsec_/)
  const key = Buffer.from(std.secret.slice(6), 'base64')
  const id = 'msg_2Lh9'
  const sig = `v1,${hmacB64(key, `${id}.${t}.${body}`)}`
  assert.equal((await post(std.url, body, { 'webhook-id': id, 'webhook-timestamp': String(t), 'webhook-signature': `v1,AAAA ${sig}` })).status, 202)
  assert.equal((await post(std.url, body, { 'webhook-id': 'msg_other', 'webhook-timestamp': String(t), 'webhook-signature': sig })).json.error.code, 'hook_signature_invalid', 'the id is signed')
})

// ------------------------------------------------------------------------------------------------ unit: verifySignature

const req = (raw: string, headers: Record<string, string>) => ({ raw: Buffer.from(raw), header: (n: string) => headers[n.toLowerCase()] })
const code = (fn: () => unknown) => { try { fn(); return 'ok' } catch (e) { return (e as { code: string }).code } }

test('verifySignature: stripe, hmac with prefix, base64 and a timestamp header; wrong encodings fail closed', () => {
  const secret = 'whsec_test_0123456789abcdef'
  const body = '{"id":"evt_1"}'
  const nowMs = 1_800_000_000_000
  const t = String(nowMs / 1000)
  const stripe: SignatureConfig = { scheme: 'stripe' }
  assert.equal(code(() => verifySignature(stripe, secret, req(body, { 'stripe-signature': `t=${t},v1=${hmacHex(secret, `${t}.${body}`)}` }), nowMs)), 'ok')
  assert.equal(code(() => verifySignature(stripe, secret, req(body, { 'stripe-signature': `t=${t},v0=${hmacHex(secret, `${t}.${body}`)}` }), nowMs)), 'hook_signature_missing')
  assert.equal(code(() => verifySignature(stripe, secret, req(body, { 'stripe-signature': `t=${t},v1=${hmacHex(secret, `${t}.${body}`)}` }), nowMs + 301_000)), 'hook_signature_expired')
  assert.equal(code(() => verifySignature(stripe, secret, req(body, { 'stripe-signature': `t=${t},v1=${hmacHex(secret, `${t}.${body}`)}` }), nowMs - 301_000)), 'hook_signature_expired', 'a timestamp from the future is refused too')

  const custom: SignatureConfig = { scheme: 'hmac', header: 'X-Signature', encoding: 'base64', prefix: 'sha256=', timestampHeader: 'X-Timestamp' }
  const ms = String(nowMs) // milliseconds are accepted
  const good = { 'x-signature': `sha256=${hmacB64(secret, `${ms}.${body}`)}`, 'x-timestamp': ms }
  assert.equal(code(() => verifySignature(custom, secret, req(body, good), nowMs)), 'ok')
  assert.equal(code(() => verifySignature(custom, secret, req(body, { ...good, 'x-timestamp': 'yesterday' }), nowMs)), 'hook_signature_missing')
  assert.equal(code(() => verifySignature(custom, secret, req(body, { ...good, 'x-signature': hmacB64(secret, `${ms}.${body}`) }), nowMs)), 'hook_signature_missing', 'the prefix is required')
  assert.equal(code(() => verifySignature(custom, secret, req(body, { ...good, 'x-signature': `sha256=${hmacHex(secret, `${ms}.${body}`)}` }), nowMs)), 'hook_signature_invalid', 'hex where base64 is expected')
  const plain: SignatureConfig = { scheme: 'hmac', header: 'X-Sig' }
  assert.equal(code(() => verifySignature(plain, secret, req(body, { 'x-sig': hmacHex(secret, body) }), nowMs)), 'ok')
  assert.equal(code(() => verifySignature(plain, secret, req(body, { 'x-sig': hmacHex(secret, body).toUpperCase() }), nowMs)), 'ok', 'hex is case-insensitive')
  assert.equal(code(() => verifySignature(plain, secret, req(body, { 'x-sig': hmacHex(secret, body) + '00' }), nowMs)), 'hook_signature_invalid', 'a longer digest')
  assert.equal(code(() => verifySignature(plain, secret, req(body, { 'x-sig': '' }), nowMs)), 'hook_signature_missing')
})

test('signature config: the validator names the problems', () => {
  assert.deepEqual(signatureIssues({ scheme: 'github' }), [])
  assert.match(signatureIssues({ scheme: 'hmac' })[0], /header is required/)
  assert.match(signatureIssues({ scheme: 'github', header: 'X-A' })[0], /applies to scheme "hmac" only/)
  assert.ok(signatureIssues({ scheme: 'nope' }).length)
  const v = validateDefinition(def('x', { scheme: 'hmac', encoding: 'base64' }) as never)
  assert.ok(v.issues.some((i) => i.code === 'invalid_signature_config' && i.path === 'trigger.signature'))
  const ok = validateDefinition(def('x', { scheme: 'stripe', toleranceSeconds: 600 }) as never)
  assert.ok(!ok.issues.some((i) => i.level === 'error'), JSON.stringify(ok.issues))
})

// ------------------------------------------------------------------------------------------------ security review (TES-589)

test('review: a replay counts as seen after its run is pruned, and a request the filter refused is seen too', async () => {
  const { automations } = await import('../src/automations/service.ts')
  const svc = automations(h.app)
  const { url, secret } = await enable('gh-prune', { scheme: 'github' })
  const body = '{"order":1}'
  const sig = { 'x-hub-signature-256': `sha256=${hmacHex(secret, body)}` }
  const first = await post(url, body, sig)
  assert.equal(first.status, 202, first.text)
  await svc.engine.drain()
  // The run is gone (retention); the request is still remembered.
  svc.store.pruneRuns(pid, 'gh-prune', new Date(Date.now() + 2 * 864e5).toISOString())
  assert.equal(svc.store.run(first.json.runId), undefined, 'the run was pruned')
  const replay = await post(url, body, sig)
  assert.deepEqual([replay.status, replay.json.duplicate], [200, true], replay.text)
  // A trigger filter that refuses the body: refused once, then seen (a replay cannot wake waiting runs again).
  const filtered = { ...def('gh-filter', {}), trigger: { type: 'incoming', signature: { scheme: 'github' }, filter: '$trigger.input.ok == true' } }
  assert.equal((await call('PUT', `${A}/automations/gh-filter`, { token: writeTok, body: { definition: filtered } })).status, 200)
  const en = await call('PATCH', `${A}/automations/gh-filter`, { body: { enabled: true }, token: writeTok })
  const furl = `/p/${pid}/v1/automations/gh-filter/hooks/${en.json.incoming.key}`
  const fsig = { 'x-hub-signature-256': `sha256=${hmacHex(en.json.incoming.signingSecret, body)}` }
  assert.equal((await post(furl, body, fsig)).json.error.code, 'trigger_filter_false')
  const again = await post(furl, body, fsig)
  assert.deepEqual([again.status, again.json.duplicate, again.json.runId], [200, true, null])
  // A new secret starts the list over: the same body signed with it is new.
  const fresh = (await call('POST', `${A}/automations/gh-prune/hook-secret`, { token: writeTok, body: {} })).json.signing.secret
  const after = await post(url, body, { 'x-hub-signature-256': `sha256=${hmacHex(fresh, body)}` })
  assert.equal(after.status, 202, after.text)
})

test('review: a "whsec_" secret that is not base64 of 16+ bytes is refused, never used as an empty key', async () => {
  const junk = 'whsec_!!!!!!!!!!!!!!!!!!!!'
  const body = Buffer.from('{"a":1}')
  const nowMs = Date.now()
  const t = String(Math.floor(nowMs / 1000))
  const forged = createHmac('sha256', Buffer.alloc(0)).update(`id1.${t}.`).update(body).digest('base64')
  const headers: Record<string, string> = { 'webhook-id': 'id1', 'webhook-timestamp': t, 'webhook-signature': `v1,${forged}` }
  const r = { raw: body, header: (n: string) => headers[n.toLowerCase()] }
  for (const bad of [junk, 'whsec_c2hvcnQ=', 'whsec_' + 'A'.repeat(23)]) {
    assert.throws(() => verifySignature({ scheme: 'standard' }, bad, r, nowMs), (e: any) => e.status === 401 && e.code === 'hook_signature_unverifiable', bad)
  }
  await enable('std-junk', { scheme: 'standard' })
  for (const bad of [junk, 'whsec_c2hvcnQ=']) {
    const res = await call('POST', `${A}/automations/std-junk/hook-secret`, { token: writeTok, body: { secret: bad } })
    assert.deepEqual([res.status, res.json.error.code], [422, 'invalid_hook_secret'], bad)
  }
  // A valid whsec_ secret (32 bytes) and a plain one still work.
  assert.equal((await call('POST', `${A}/automations/std-junk/hook-secret`, { token: writeTok, body: { secret: `whsec_${Buffer.alloc(32, 7).toString('base64')}` } })).status, 200)
  assert.equal((await call('POST', `${A}/automations/std-junk/hook-secret`, { token: writeTok, body: { secret: 'plain-secret-0123456789' } })).status, 200)
})

test('review: rotate_automation_hook_key masks a pasted secret in logs and held-call cards', async () => {
  const { personTools } = await import('../src/mcp/server.ts')
  const { resolveAccess } = await import('../src/auth/permissions.ts')
  const owner = h.app.admin.userByEmail('owner@sec.test')!
  const tool = personTools(h.app, h.app.project(pid), resolveAccess({ kind: 'user', user: owner }, pid, () => undefined)).find((x) => x.name === 'rotate_automation_hook_key')!
  assert.deepEqual(tool.sensitiveArgs, ['secret'])
})
