// TES-889: the pauses of the notifications module (GET, PUT …/notification-pauses; src/notifications/pause.ts): rules,
// digests and the chat app each pause for a place and those below it, what waits stays in the queue, a test still
// works, only administrators pause, and what an upgrade paused needs a person's approval when an agent resumes it. The
// digests' side is in test/digests-sources.test.ts. The receiver is a local HTTP server.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-notification-pauses-012345'
const { securityHarness } = await import('./security-helpers.ts')
const { notifications } = await import('../src/notifications/service.ts')
const { chatOn, requireChat } = await import('../src/notifications/pause.ts')
const { setInstanceModules } = await import('../src/modules.ts')

const hits: any[] = []
const receiver = createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c }); req.on('end', () => { hits.push(JSON.parse(b)); res.end('ok') }) })
await new Promise<void>((r) => receiver.listen(0, '127.0.0.1', r))
const h = await securityHarness()
const { app, call, pid } = h
const svc = notifications(app)
svc.allowPrivate = true
after(() => { receiver.close(); h.cleanup() })

const P = `/v1/projects/${pid}`
const oid = app.admin.project(pid)!.organizationId!
const O = `/v1/organizations/${oid}`
const take = () => hits.splice(0)
const pump = async () => { await new Promise((r) => setTimeout(r, 30)); await svc.settle(); await svc.tick() }
const publish = async (id: string) => assert.equal((await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: id, _type: 'post', title: id } }] } })).status, 200)
const pause = (at: string, body: object, as: object = {}) => call('PUT', `${at}/notification-pauses`, { body, ...as })
const states = async (at = P) => (await call('GET', `${at}/notification-pauses`)).json.parts
let channel = ''

test('setup: a channel and a rule', async () => {
  setInstanceModules(app, { notifications: true })
  await call('POST', `${P}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })
  const c = await call('POST', `${P}/notification-channels`, { body: { name: 'Hook', kind: 'webhook', url: `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook` } })
  assert.equal(c.status, 201, c.text)
  channel = c.json.channel.id
  const r = await call('POST', `${P}/notification-rules`, { body: { name: 'Posts', enabled: true, channels: [channel], filters: { action: ['document.*'], docType: ['post'] }, batchSeconds: 0 } })
  assert.equal(r.status, 201, r.text)
  await publish('one')
  await pump()
  assert.equal(take().length, 1)
})

test('denial: anonymous, an editor, a token without admin and an administrator of another level', async () => {
  const body = { part: 'rules', paused: true }
  assert.equal((await pause(P, body, { anonymous: true })).status, 401)
  const editor = await h.member('editor@pause.test', 'editor'), admin = await h.member('admin@pause.test', 'admin')
  assert.equal((await pause(P, body, { cookie: editor.cookie, csrf: editor.csrf })).status, 403)
  assert.equal((await call('GET', `${P}/notification-pauses`, { cookie: editor.cookie, csrf: editor.csrf })).status, 403)
  assert.equal((await pause(P, body, { token: await h.token(['content:read']) })).status, 403)
  for (const at of [O, '/v1/instance']) assert.ok([403, 404].includes((await pause(at, body, { cookie: admin.cookie, csrf: admin.csrf })).status), at)
  assert.deepEqual(await states(), { rules: { own: null, effective: null }, digests: { own: null, effective: null }, chat: { own: null, effective: null } })
  for (const bad of [{ paused: true }, { part: 'email', paused: true }, { part: 'rules' }, { part: 'rules', paused: true, until: 'soon' }, { part: 'rules', paused: true, x: 1 }]) {
    const r = await pause(P, bad)
    assert.equal(r.status, 400, JSON.stringify(bad)); assert.ok(r.json.error.hint)
  }
})

test('the rules paused: nothing matches, what waits stays, a test works, an automation\'s message is refused; resumed, it goes on', async () => {
  // A message in the queue when the pause begins (the rule's window is one minute).
  const rule = (await call('GET', `${P}/notification-rules`)).json.rules[0]
  await call('PATCH', `${P}/notification-rules/${rule.id}`, { body: { batchSeconds: 60 } })
  await publish('two')
  await new Promise((r) => setTimeout(r, 30)); await svc.settle()
  const waiting = () => (app.admin.db.prepare("SELECT COUNT(*) AS n FROM notification_deliveries WHERE status = 'pending'").get() as { n: number }).n
  assert.equal(Number(waiting()), 1)
  const p = await pause(P, { part: 'rules', paused: true })
  assert.deepEqual([p.status, p.json.changed, p.json.own.level, p.json.own.reason], [200, true, 'project', null], p.text)
  app.admin.db.prepare("UPDATE notification_deliveries SET next_attempt_at = ? WHERE status = 'pending'").run(new Date(Date.now() - 1000).toISOString())
  await publish('three')
  await pump()
  assert.equal(take().length, 0, 'nothing leaves')
  assert.equal(Number(waiting()), 1, 'the message still waits, and the new entry matched nothing')
  assert.equal((await call('POST', `${P}/notification-channels/${channel}/test`)).json.ok, true)
  assert.equal(take().length, 1)
  await assert.rejects(async () => svc.postFromAutomation(pid, channel, { title: 'x', automation: 'Flow' }, 'k1'), (e: any) => e.code === 'notifications_paused' && e.status === 409 && !!e.hint)
  assert.equal((await pause(P, { part: 'rules', paused: true })).json.changed, false)
  const back = await pause(P, { part: 'rules', paused: false })
  assert.deepEqual([back.json.changed, back.json.own], [true, null])
  app.admin.db.prepare("UPDATE notification_deliveries SET next_attempt_at = ? WHERE status = 'pending'").run(new Date(Date.now() - 1000).toISOString())
  await pump()
  assert.equal(take().length, 1, 'what waited is sent')
})

test('an organization\'s pause reaches its projects, which cannot lift it; until ends it by itself', async () => {
  await pause(O, { part: 'rules', paused: true, until: new Date(Date.now() + 3600e3).toISOString() })
  const s = await states()
  assert.deepEqual([s.rules.own, s.rules.effective.level, s.digests.effective], [null, 'organization', null])
  assert.equal((await pause(P, { part: 'rules', paused: false })).json.changed, false)
  assert.equal((await states()).rules.effective.level, 'organization')
  const key = `notifications:paused:rules:organization:${oid}`
  app.admin.settings.set(key, { ...(app.admin.settings.get(key) as object), until: new Date(Date.now() - 1).toISOString() })
  assert.equal((await states()).rules.effective, null)
  await pause(O, { part: 'rules', paused: false })
})

test('what an upgrade paused: an agent\'s change waits for a person\'s approval, a person resumes it', async () => {
  const key = `notifications:paused:digests:project:${pid}`
  const hold = { until: null, by: null, at: new Date().toISOString(), reason: 'upgrade' }
  const token = await h.token(['admin'])
  // An ordinary pause is agent work, both ways.
  assert.equal((await pause(P, { part: 'digests', paused: true }, { token })).status, 200)
  assert.equal((await pause(P, { part: 'digests', paused: false }, { token })).status, 200)
  app.admin.settings.set(key, hold)
  assert.equal((await states()).digests.own.reason, 'upgrade')
  for (const body of [{ part: 'digests', paused: false }, { part: 'digests', paused: true, until: new Date(Date.now() + 60_000).toISOString() }]) {
    const mcp = (await call('POST', '/mcp', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'call_api', arguments: { method: 'PUT', path: `${P}/notification-pauses`, body } } } })).json
    assert.match(mcp.result.content[0].text, /approv/i, mcp.result.content[0].text)
    assert.deepEqual(app.admin.settings.get(key), hold, 'nothing changed')
  }
  assert.equal((await pause(P, { part: 'rules', paused: true }, { token })).status, 200, 'another part is not held')
  await pause(P, { part: 'rules', paused: false })
  const r = await pause(P, { part: 'digests', paused: false })
  assert.deepEqual([r.status, r.json.changed, r.json.own], [200, true, null])
})

test('TES-893: update_settings pauses and resumes at every scope; an editor may not, and an upgrade\'s pause is not lifted here', async () => {
  const pat = (await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'pauses' } })).json.secret as string
  const mcp = async (token: string, name: string, args: object) => {
    const r = (await call('POST', '/mcp', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json
    return { ok: !r.error && !r.result.isError, text: r.error ? JSON.stringify(r.error) : r.result.content[0].text as string }
  }
  const section = 'notificationPauses'
  for (const [scope, at] of [['project', P], ['organization', O], ['instance', '/v1/instance']]) {
    const where = { scope, section, ...(scope === 'organization' ? { organizationId: oid } : {}) }
    const set = await mcp(pat, 'update_settings', { ...where, value: { part: 'digests', paused: true } })
    assert.ok(set.ok, `${scope}: ${set.text}`)
    assert.equal((await states(at)).digests.own?.level, scope)
    const read = await mcp(pat, 'get_settings', where)
    assert.equal(JSON.parse(read.text).digests.own?.level, scope, read.text)
    assert.ok((await mcp(pat, 'update_settings', { ...where, value: { part: 'digests', paused: false } })).ok)
    assert.equal((await states(at)).digests.own, null)
  }
  const value = { part: 'digests', paused: true }
  assert.equal((await mcp(await h.token(['content:read', 'content:write']), 'update_settings', { section, value })).ok, false)
  assert.equal((await mcp(await h.token(['admin']), 'update_settings', { scope: 'instance', section, value })).ok, false)
  assert.equal((await states()).digests.effective, null, 'nothing was paused')
  const key = `notifications:paused:digests:project:${pid}`
  app.admin.settings.set(key, { until: null, by: null, at: new Date().toISOString(), reason: 'upgrade' })
  const held = await mcp(pat, 'update_settings', { section, value: { part: 'digests', paused: false } })
  assert.equal(held.ok, false)
  assert.match(held.text, /approval_required/)
  assert.equal((await states()).digests.own.reason, 'upgrade')
  await pause(P, { part: 'digests', paused: false })
})

test('the chat app works with its module, the AI module and no pause; the reason it does not is in the error', async () => {
  const code = () => { try { requireChat(app, pid); return null } catch (e) { return `${(e as { code: string }).code} ${JSON.stringify((e as { details?: object }).details)}` } }
  setInstanceModules(app, { ai: true })
  assert.deepEqual([chatOn(app, pid), code()], [true, null])
  setInstanceModules(app, { ai: false })
  assert.equal(chatOn(app, pid), false)
  assert.match(code()!, /^module_disabled .*"ai"/)
  setInstanceModules(app, { ai: true })
  await pause('/v1/instance', { part: 'chat', paused: true })
  assert.equal(chatOn(app, pid), false)
  assert.match(code()!, /^notifications_paused /)
  await pause('/v1/instance', { part: 'chat', paused: false })
  assert.equal(chatOn(app, pid), true)
})

test('the module off: the pauses are hidden with it, and stay stored', async () => {
  await pause(P, { part: 'digests', paused: true })
  setInstanceModules(app, { notifications: false })
  const r = await call('GET', `${P}/notification-pauses`)
  assert.deepEqual([r.status, r.json.error.code], [404, 'module_disabled'])
  setInstanceModules(app, { notifications: true })
  assert.equal((await states()).digests.own.level, 'project')
})
