// 0.55 review (access): regression tests for the findings of the authentication, authorization and MCP review.
//   - MCP: dryRun: true on a tool without a dry run no longer skips the confirmation and the approval queue.
//   - MCP: a JSON-RPC batch is capped and spends the credential's rate limit per request in it.
//   - Activity: bulk events do not list documents outside the reader's type scope or of private types it was not granted.
//   - Account: changing the password ends outstanding reset links; an unreadable stored hash is a wrong password.
//   - OAuth grants: anonymous callers get 401 before the grant is looked up.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { documentsArchive } from './archive-helpers.ts' // TES-517 C13
import { securityHarness } from './security-helpers.ts'
import { verifyPassword, hashPassword } from '../src/auth/password.ts'
import { mcpLimits } from '../src/mcp/server.ts'

import './all-modules.ts' // optional modules are off by default; this file runs with every module on
const h = await securityHarness()
after(() => h.cleanup())
const { app, call } = h
const M = `/v1/projects/${h.pid}`
const P = `/p/${h.pid}/v1`
const ok = <T extends { status: number; text: string }>(r: T, what: string): T => { if (r.status >= 300) throw new Error(`${what}: ${r.status} ${r.text.slice(0, 300)}`); return r }

ok(await call('POST', `${M}/schema/deploy`, { body: { schema: { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'note', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'secret', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }] },
] } } }), 'schema')

let rpcId = 0
const rpc = async (token: string, body: unknown) => call('POST', '/mcp', { token, body })
const one = (method: string, params?: unknown) => ({ jsonrpc: '2.0', id: ++rpcId, method, params })
const tool = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const r = (await rpc(token, one('tools/call', { name, arguments: args }))).json
  if (r.error) return { ok: false, data: { code: `jsonrpc_${r.error.code}`, message: r.error.message } as any }
  const parsed = JSON.parse(r.result.content[0].text)
  return { ok: !r.result.isError, data: r.result.isError ? parsed.error : parsed }
}
const newToken = async (body: Record<string, unknown>) => ok(await call('POST', `${M}/tokens`, { body: { currentPassword: 'owner-password-1', ...body } }), 'token').json as { secret: string; token: { id: string } }
const tokenExists = async (id: string) => (await call('GET', `${M}/tokens`)).json.tokens.some((t: { id: string }) => t.id === id)

// ---------------------------------------------------------------------------------------------- MCP: dry runs
const newRule = async (name: string) => {
  const channel = ok(await call('POST', `${M}/notification-channels`, { body: { name: `${name} mail`, kind: 'email', addresses: ['review@example.org'] } }), 'channel').json.channel.id as string
  return ok(await call('POST', `${M}/notification-rules`, { body: { name, filters: { action: ['document.*'] }, channels: [channel] } }), 'rule').json.rule.id as string
}
const ruleExists = async (id: string) => (await call('GET', `${M}/notification-rules`)).json.rules.some((r: { id: string }) => r.id === id)

test('MCP: dryRun on a tool without a dry run is refused; it never stands in for confirm', async () => {
  const admin = (await newToken({ label: 'admin agent', permissions: ['admin'] })).secret
  const victim = await newRule('victim')
  // delete_notification_rule needs confirm: true and has no dryRun argument: the flag must not skip the confirmation.
  const dry = await tool(admin, 'delete_notification_rule', { id: victim, dryRun: true })
  assert.equal(dry.ok, false)
  assert.equal(dry.data.code, 'dry_run_unsupported')
  assert.match(dry.data.hint, /confirm: true/)
  assert.equal(await ruleExists(victim), true, 'the rule survived the "dry run"')
  assert.equal((await tool(admin, 'delete_notification_rule', { id: victim })).data.code, 'confirmation_required')
  assert.equal((await tool(admin, 'delete_notification_rule', { id: victim, confirm: true })).ok, true)
  assert.equal(await ruleExists(victim), false)
  // Tokens are Studio only: revoke_token is not a tool, and the route refuses the agent's token.
  const gone = (await rpc(admin, one('tools/call', { name: 'revoke_token', arguments: { id: 'tok_x', confirm: true } }))).json
  assert.equal(gone.error?.data?.code, 'unknown_tool', JSON.stringify(gone))
  const tokenVictim = (await newToken({ label: 'victim', role: 'viewer' })).token.id
  const viaHttp = await call('DELETE', `${M}/tokens/${tokenVictim}`, { token: admin })
  assert.equal(viaHttp.status, 403, viaHttp.text)
  assert.equal(viaHttp.json.error.code, 'studio_only')
  assert.equal(await tokenExists(tokenVictim), true)
})

test('MCP: dryRun on a tool without a dry run does not skip the approval queue of an agent policy', async () => {
  const held = (await newToken({ label: 'held agent', permissions: ['admin'], policy: { requireApproval: ['writes'] } })).secret
  const victim = await newRule('victim 2')
  const dry = await tool(held, 'delete_notification_rule', { id: victim, dryRun: true })
  assert.equal(dry.data.code, 'dry_run_unsupported')
  assert.equal(await ruleExists(victim), true, 'nothing ran without a person')
  const queued = await tool(held, 'delete_notification_rule', { id: victim, confirm: true })
  assert.equal(queued.data.status, 'approval_required')
  assert.equal(await ruleExists(victim), true)
  // A write tool without confirm and without a dry run (create_preview_link) is refused the same way.
  const made = await tool(held, 'create_preview_link', { document: 'keep-me', label: 'sneaky', dryRun: true })
  assert.equal(made.data.code, 'dry_run_unsupported')
  assert.ok(!(await call('GET', `${M}/preview-links`)).text.includes('sneaky'))
})

test('TES-933: a dry run the call would lose on its way is refused: restoring a deleted comment neither skips the approval nor runs', async () => {
  const held = (await newToken({ label: 'held restorer', permissions: ['admin'], policy: { requireApproval: ['writes'] } })).secret
  ok(await call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ createIfNotExists: { _id: 'commented', _type: 'post', title: 'Commented' } }] } }), 'doc')
  const id = ok(await call('POST', `${P}/comments/production`, { body: { documentId: 'commented', body: 'taken back' } }), 'comment').json.comment.id as string
  ok(await call('DELETE', `${P}/comments/production/${id}`), 'delete')
  const deleted = async () => ((await call('GET', `${P}/trash/production?kind=comments`)).json.items as { id: string }[]).some((x) => x.id === id)
  assert.equal(await deleted(), true)
  assert.equal((await tool(held, 'restore_deleted_document', { kind: 'comments', id, dryRun: true })).data.code, 'dry_run_unsupported')
  assert.equal((await tool(held, 'call_api', { method: 'POST', path: `${P}/trash/production/restore`, body: { kind: 'comments', id }, dryRun: true })).data.code, 'dry_run_unsupported')
  assert.equal((await call('POST', `${P}/trash/production/restore?dryRun=1`, { body: { kind: 'comments', id } })).json.error.code, 'dry_run_unsupported')
  assert.equal(await deleted(), true, 'nothing was restored')
  assert.equal((await tool(held, 'restore_deleted_document', { kind: 'comments', id })).data.status, 'approval_required')
  assert.equal(await deleted(), true)
})

test('MCP: real dry runs keep working without confirm and without approval', async () => {
  const held = (await newToken({ label: 'held writer', permissions: ['content:read', 'content:write', 'content:publish'], policy: { requireApproval: ['writes'] } })).secret
  ok(await call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'keep-me', _type: 'post', title: 'Keep' } }] } }), 'doc')
  const dry = await tool(held, 'delete_document', { ids: ['keep-me'], dryRun: true })
  assert.equal(dry.ok, true, JSON.stringify(dry.data))
  assert.notEqual(dry.data.status, 'approval_required')
  assert.equal((await call('GET', `${P}/data/doc/production/keep-me`)).json.documents.length, 1, 'a dry run deletes nothing')
  assert.equal((await tool(held, 'delete_document', { ids: ['keep-me'], confirm: true })).data.status, 'approval_required')
})

// ---------------------------------------------------------------------------------------------- MCP: ask before publishing
test('MCP: "ask before publishing" holds every way to publish, and no draft write', async () => {
  const held = (await newToken({ label: 'drafting agent', permissions: ['content:read', 'content:write', 'content:publish'], policy: { requireApproval: ['content.publish'] } })).secret
  for (const id of ['pa', 'pb', 'pc']) ok(await call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: `drafts.${id}`, _type: 'post', title: id } }] } }), 'draft')
  const waits = async (name: string, args: Record<string, unknown>) => {
    const r = await tool(held, name, args)
    assert.equal(r.data.status, 'approval_required', `${name} ${JSON.stringify(args).slice(0, 120)}: ${JSON.stringify(r.data).slice(0, 200)}`)
  }
  await waits('publish', { ids: ['pa'] })
  await waits('run_document_actions', { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'pa', draftId: 'drafts.pa' }] })
  await waits('run_document_actions', { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'pa', draftId: 'drafts.pa', patch: { set: { title: 'x' } } }, { actionType: 'sanity.action.document.delete', publishedId: 'pb' }] })
  await waits('mutate', { mutations: [{ createOrReplace: { _id: 'pb', _type: 'post', title: 'live at once' } }] })
  await waits('mutate', { mutations: [{ create: { _type: 'post', title: 'no id is a published id' } }] })
  await waits('mutate', { mutations: [{ patch: { id: 'pb', set: { title: 'patched live' } } }] })
  await waits('mutate', { mutations: [{ patch: { query: '*[_type == "post"]', set: { title: 'everything' } } }] })
  await waits('mutate', { mutations: [{ patch: { id: 'drafts.pa', set: { title: 'fine' } } }, { delete: { id: 'pc' } }] })
  await waits('call_api', { method: 'POST', path: `${P}/data/mutate/production`, body: { mutations: [{ createOrReplace: { _id: 'pc', _type: 'post', title: 'live via the API' } }] } })
  await waits('call_api', { method: 'POST', path: `${P}/data/mutate/production`, body: { mutations: [{ patch: { id: 'pc', set: { title: 'patched' } } }] } })
  await waits('call_api', { method: 'POST', path: `${P}/data/actions/production`, body: { actions: [{ actionType: 'sanity.action.document.unpublish', publishedId: 'pa', draftId: 'drafts.pa' }] } })
  await waits('call_api', { method: 'POST', path: `${P}/trash/production/restore`, body: { id: 'pa' } })
  await waits('restore_deleted_document', { id: 'pa' })
  await waits('import_archive', { base64: Buffer.from(await documentsArchive([{ _id: 'pz', _type: 'post', title: 'imported' }] as never)).toString('base64'), as: 'published', confirm: true })
  const published = (await call('GET', `${P}/data/query/production?query=${encodeURIComponent('*[_id in ["pa","pb","pc"]]._id')}&perspective=published`)).json.result
  assert.deepEqual(published, [], 'nothing was published without a person')
  // Draft writes run, by every route.
  const runs = async (name: string, args: Record<string, unknown>) => {
    const r = await tool(held, name, args)
    assert.ok(r.ok && r.data.status !== 'approval_required', `${name}: ${JSON.stringify(r.data).slice(0, 200)}`)
  }
  await runs('edit_document', { id: 'pa', set: { title: 'draft edit' } })
  await runs('mutate', { mutations: [{ patch: { id: 'drafts.pa', set: { title: 'draft patch' } } }, { createOrReplace: { _id: 'drafts.pd', _type: 'post', title: 'new draft' } }] })
  await runs('run_document_actions', { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'pa', draftId: 'drafts.pa', patch: { set: { title: 'draft action' } } }] })
  await runs('call_api', { method: 'POST', path: `${P}/data/mutate/production`, body: { mutations: [{ patch: { id: 'drafts.pa', set: { title: 'draft via the API' } } }] } })
})

// ---------------------------------------------------------------------------------------------- MCP: batches
test('MCP: a JSON-RPC batch is capped and every request in it counts against the rate limit', async () => {
  const t = await newToken({ label: 'limited agent', role: 'viewer' })
  ok(await call('PATCH', `${M}/tokens/${t.token.id}`, { body: { rateLimit: 6 } }), 'rate limit')
  const tooMany = await rpc(t.secret, Array.from({ length: mcpLimits.batch + 1 }, () => one('ping')))
  assert.equal(tooMany.status, 400)
  assert.equal(tooMany.json.error.data.code, 'batch_too_large')
  // 1 request spent above; a batch of 4 spends 4 more (5 of 6).
  const batch = await rpc(t.secret, Array.from({ length: 4 }, () => one('ping')))
  assert.equal(batch.status, 200)
  assert.equal(batch.json.length, 4)
  // A batch of 3 needs 3, only 1 is left: the whole request is refused, like three requests would be.
  const over = await rpc(t.secret, Array.from({ length: 3 }, () => one('tools/call', { name: 'get_project_context', arguments: {} })))
  assert.equal(over.status, 429)
  assert.equal(over.json.error.code, 'rate_limited')
  assert.ok(over.headers.get('retry-after'))
})

// ---------------------------------------------------------------------------------------------- activity: bulk events
ok(await call('POST', `${P}/data/mutate/production`, { body: { mutations: [
  { create: { _id: 'post-1', _type: 'post', title: 'Public post' } },
  { create: { _id: 'note-1', _type: 'note', title: 'Internal note title' } },
  { create: { _id: 'secret-1', _type: 'secret', title: 'Private submission' } },
] } }), 'bulk write')
ok(await call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'secret-2', _type: 'secret', title: 'Alone' } }] } }), 'single private write')

const bulkOf = (events: any[]) => events.find((e) => Array.isArray(e.details?.documents) && e.details.documents.some((d: { id: string }) => d.id === 'post-1'))
const idsOf = (e: any) => (e.details.documents as { id: string }[]).map((d) => d.id).sort()

test('activity: a document reader sees a bulk event without the private documents it was not granted', async () => {
  const viewer = (await newToken({ label: 'website', permissions: ['content:read'] })).secret
  const r = ok(await call('GET', `${M}/activity/documents/post-1`, { token: viewer }), 'per-document activity')
  const e = bulkOf(r.json.events)
  assert.ok(e, 'the bulk event lists the document')
  assert.deepEqual(idsOf(e), ['note-1', 'post-1'])
  assert.equal(e.details.hidden, 1)
  assert.ok(!r.text.includes('secret-1'), 'the private document id is not in the answer')
  // With the grant, the same event lists it.
  const granted = (await newToken({ label: 'forms reader', permissions: ['content:read'], types: { read: ['*', 'secret'] } })).secret
  const g = bulkOf(ok(await call('GET', `${M}/activity/documents/post-1`, { token: granted }), 'granted').json.events)
  assert.deepEqual(idsOf(g), ['note-1', 'post-1', 'secret-1'])
  assert.equal(g.details.hidden, undefined)
})

test('activity: a type-scoped activity reader gets bulk events narrowed in the list, the detail and the export', async () => {
  const role = ok(await call('POST', `${M}/roles`, { body: { name: 'post_auditor', permissions: ['content:read', 'activity:read'], types: { read: ['post'] } } }), 'role').json.role
  const m = await h.member('auditor@review.test', role.id)
  const as = { cookie: m.cookie, csrf: m.csrf }
  const list = ok(await call('GET', `${M}/activity?category=content`, as), 'activity list')
  const e = bulkOf(list.json.events)
  assert.deepEqual(idsOf(e), ['post-1'])
  assert.equal(e.details.hidden, 2)
  for (const leak of ['note-1', 'Internal note title', 'secret-1', 'secret-2']) assert.ok(!list.text.includes(leak), `${leak} is not in the list`)
  const detail = ok(await call('GET', `${M}/activity/${e.id}`, as), 'detail')
  assert.deepEqual(idsOf(detail.json.event), ['post-1'])
  for (const format of ['ndjson', 'json', 'csv']) {
    const x = ok(await call('GET', `${M}/activity/export?format=${format}`, as), `export ${format}`)
    assert.ok(x.text.includes('post-1'), `${format}: the readable document is exported`)
    for (const leak of ['note-1', 'Internal note title', 'secret-1']) assert.ok(!x.text.includes(leak), `${format}: ${leak} is not exported`)
  }
  // The project admin still sees everything.
  const full = bulkOf(ok(await call('GET', `${M}/activity?category=content`), 'admin list').json.events)
  assert.deepEqual(idsOf(full), ['note-1', 'post-1', 'secret-1'])
})

test('activity: a token with activity:read but no private grant sees no events of private documents', async () => {
  const auditor = (await newToken({ label: 'audit export', permissions: ['content:read', 'activity:read'] })).secret
  const list = ok(await call('GET', `${M}/activity?category=content&pageSize=200`, { token: auditor }), 'list')
  assert.ok(list.json.events.length > 0)
  assert.ok(!list.json.events.some((e: any) => e.docType === 'secret' || e.target?.id === 'secret-2'), 'no single event of a private type')
  for (const leak of ['secret-1', 'secret-2']) assert.ok(!list.text.includes(leak), `${leak} is not in the list`)
  const granted = (await newToken({ label: 'audit with grant', permissions: ['content:read', 'activity:read'], types: { read: null } })).secret
  assert.ok(ok(await call('GET', `${M}/activity?category=content&pageSize=200`, { token: granted }), 'granted list').text.includes('secret-2'))
})

// ---------------------------------------------------------------------------------------------- account
test('changing the password ends outstanding reset links', async () => {
  const u = app.admin.createUser({ email: 'changer@review.test', name: 'Changer', passwordHash: await hashPassword('first-password-1'), status: 'active' })
  const ticket = app.identity.store.createTicket(u.id, 'reset', 3600e3)
  assert.equal((await call('POST', '/v1/auth/reset-password/check', { anonymous: true, body: { ticket } })).json.valid, true)
  const s = await h.login('changer@review.test', 'first-password-1')
  ok(await call('PATCH', '/v1/auth/me', { cookie: s.cookie, csrf: s.csrf, body: { currentPassword: 'first-password-1', password: 'second-password-2' } }), 'password change')
  assert.equal((await call('POST', '/v1/auth/reset-password/check', { anonymous: true, body: { ticket } })).json.valid, false)
  const reset = await call('POST', '/v1/auth/reset-password', { anonymous: true, body: { ticket, password: 'attacker-password-3' } })
  assert.equal(reset.status, 400)
  assert.equal(reset.json.error.code, 'invalid_ticket')
  assert.equal((await h.login('changer@review.test', 'second-password-2')).status, 200)
})

test('verifyPassword: an unreadable stored hash is a wrong password, never an exception', async () => {
  const good = await hashPassword('correct horse battery')
  assert.equal(await verifyPassword('correct horse battery', good), true)
  for (const broken of ['scrypt', 'scrypt$32768$8$1', 'scrypt$32768$8$1$$', 'scrypt$3$8$1$c2FsdA$aGFzaA', 'scrypt$x$y$z$c2FsdA$aGFzaA', 'bcrypt$whatever', '']) {
    assert.equal(await verifyPassword('anything', broken), false, broken)
  }
})

test('OAuth grants: anonymous callers are refused before the grant is looked up', async () => {
  const r = await call('DELETE', `${M}/oauth/grants/grt_doesnotexist`, { anonymous: true })
  assert.equal(r.status, 401)
  // A token is an agent: OAuth grants are Studio only. A person signed in gets the grant lookup (404).
  const viewer = (await newToken({ label: 'grant prober', role: 'viewer' })).secret
  const probe = await call('DELETE', `${M}/oauth/grants/grt_doesnotexist`, { token: viewer })
  assert.equal(probe.status, 403, probe.text)
  assert.equal(probe.json.error.code, 'studio_only')
  assert.equal((await call('DELETE', `${M}/oauth/grants/grt_doesnotexist`)).status, 404)
})
