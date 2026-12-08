// TES-480: AI proposals for the schema (POST /v1/projects/:pid/schema/propose; agents reach it with call_api) with a fake model:
// a new type and "suggest fields" come back as definitions with a dry run and never write; the route needs
// schema:write, follows the AI governance (project switch, roles, the AI log) and, on a schema managed in code,
// answers with code instead of a dry run.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import type { LlmProvider, LlmRequest } from '../src/ai/provider.ts'
import { listAiCalls } from '../src/ai/log.ts'

process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-0123456789abcdef-0123456789'
const h = await securityHarness()
after(() => h.cleanup())
const { app, call, pid } = h

class FakeModel implements LlmProvider {
  name = 'fake'
  model = 'fake-1'
  requests: LlmRequest[] = []
  next: unknown = {}
  async complete(req: LlmRequest) { this.requests.push(req); return { output: this.next, model: this.model, provider: this.name, usage: { inputTokens: 300, outputTokens: 120, costUsd: 0.002 } } }
}
const fake = new FakeModel()
agents(app).setProvider(fake)
const setAi = (ai: Record<string, unknown>) => app.admin.updateProject(pid, { settings: { ai } } as never)
const f = (title: string, name: string, kind: string, extra: Record<string, unknown> = {}) => ({ title, name, kind, description: '', required: false, options: [], to: [], fields: [], ...extra })
const EVENT = {
  title: 'Event', name: 'event', description: 'A public event.', notes: 'I assumed one venue per event.',
  fields: [f('Title', 'title', 'text', { required: true }), f('Slug', 'slug', 'slug'), f('Starts', 'startsAt', 'datetime', { required: true }), f('Format', 'format', 'select', { options: ['Talk', 'Workshop'] }), f('Speaker', 'speaker', 'reference', { to: ['author'] }), f('Venue', 'venue', 'reference', { to: ['venue'] })],
}
const propose = (body: unknown, opts: Record<string, unknown> = {}) => call('POST', `/v1/projects/${pid}/schema/propose`, { body, ...opts })

test('setup: a live schema with an author type, AI on', async () => {
  assert.equal((await call('PUT', `/v1/projects/${pid}/schema/owner`, { body: { owner: 'live' } })).status, 200)
  const r = await call('PUT', `/v1/projects/${pid}/schema/types/author`, { body: { type: 'document', title: 'Author', fields: [{ name: 'name', type: 'string' }] } })
  assert.equal(r.status, 200, r.text)
  setAi({ enabled: true, roles: ['owner', 'admin'] })
})

test('a new type: a definition, a dry run, nothing written, one AI log row', async () => {
  fake.next = EVENT
  const before = app.schemas.get(pid).version
  const r = await propose({ prompt: 'Events with a date, a format and a speaker' })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.mode, 'new')
  assert.equal(r.json.definition.name, 'event')
  assert.deepEqual(r.json.added, ['title', 'slug', 'startsAt', 'format', 'speaker'])
  assert.match(r.json.skipped.join(' '), /venue/)
  assert.equal(r.json.notes, 'I assumed one venue per event.')
  assert.deepEqual(r.json.problems, [])
  assert.equal(r.json.owner, 'live')
  assert.equal(r.json.dryRun.saved, false)
  assert.deepEqual(r.json.dryRun.changes.map((c: { kind: string }) => c.kind), ['type_added'])
  assert.match(r.json.code, /defineType\(\{/)
  assert.equal(r.json.model, 'fake-1')
  assert.equal(app.schemas.get(pid).version, before, 'nothing is saved')
  assert.equal(app.schemas.get(pid).get('event'), undefined)
  // The model saw the kinds, the types it may reference and the request as data.
  const req = fake.requests.at(-1)!
  assert.match(req.system, /author \(Author\)/)
  assert.match(req.system, /- select: Select/)
  assert.equal(req.input, '<request>\nEvents with a date, a format and a speaker\n</request>')
  const log = listAiCalls(app, { projectId: pid }, { page: 1, pageSize: 10 })
  assert.equal(log.calls[0].status, 'ok')
  assert.equal(log.calls[0].feature, 'action')
  // What it proposes saves as it is.
  const saved = await call('PUT', `/v1/projects/${pid}/schema/types/event`, { body: r.json.definition })
  assert.equal(saved.status, 200, saved.text)
})

test('a taken type name gets a number; suggest fields adds to the existing type', async () => {
  fake.next = EVENT
  const again = await propose({ prompt: 'Events again' })
  assert.equal(again.json.definition.name, 'event2')
  fake.next = { fields: [f('Ticket link', 'ticketUrl', 'url'), f('Title', 'title', 'text')], notes: '' }
  const r = await propose({ prompt: 'a ticket link', type: 'event' })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.mode, 'fields')
  assert.deepEqual(r.json.added, ['ticketUrl'])
  assert.equal(r.json.definition.name, 'event')
  assert.equal(r.json.definition.fields.length, 6)
  assert.deepEqual(r.json.dryRun.changes.map((c: { kind: string; path: string }) => `${c.kind} ${c.path}`), ['field_added event.ticketUrl'])
  assert.match(fake.requests.at(-1)!.system, /existing type "event"/)
  assert.equal(app.schemas.get(pid).get('event')!.fields.length, 5, 'nothing is saved')
})

test('bad input and an empty proposal', async () => {
  assert.equal((await propose({})).status, 400)
  assert.equal((await propose({ prompt: 'x'.repeat(4001) })).status, 400)
  assert.equal((await propose({ prompt: 'x', type: 'ghost' })).status, 404)
  fake.next = { title: 'Nothing', name: 'nothing', fields: [f('Venue', 'venue', 'reference', { to: ['venue'] })], notes: 'No venue type.' }
  const r = await propose({ prompt: 'venues' })
  assert.equal(r.status, 422)
  assert.equal(r.json.error.code, 'ai_no_proposal')
  assert.ok(r.json.error.hint)
  assert.match(r.json.error.details.skipped[0], /venue/)
})

test('denied: no schema:write, anonymous, role not allowed, AI off', async () => {
  fake.next = EVENT
  const calls = fake.requests.length
  const reader = await h.token(['content:read', 'content:write'])
  const denied = await propose({ prompt: 'events' }, { token: reader })
  assert.equal(denied.status, 403)
  assert.match(denied.text, /schema:write/)
  assert.equal((await propose({ prompt: 'events' }, { anonymous: true })).status, 401)
  // A token with schema:write but without ai:use, in a project whose AI roles do not cover it.
  const writer = await h.token(['content:read', 'schema:write'])
  const noAi = await propose({ prompt: 'events' }, { token: writer })
  assert.equal(noAi.status, 403)
  assert.equal(noAi.json.error.code, 'ai_forbidden')
  setAi({ enabled: false })
  const off = await propose({ prompt: 'events' }, { token: writer })
  assert.equal(off.status, 403)
  assert.equal(off.json.error.code, 'ai_disabled')
  assert.ok(off.json.error.hint)
  setAi({ enabled: true, roles: ['owner', 'admin'] })
  assert.equal(fake.requests.length, calls, 'no refused call reaches the model')
})

test('a schema managed in code: code to paste, no dry run', async () => {
  assert.equal((await call('PUT', `/v1/projects/${pid}/schema/owner`, { body: { owner: 'code' } })).status, 200)
  fake.next = { ...EVENT, name: 'meetup', title: 'Meetup' }
  const r = await propose({ prompt: 'meetups' })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.owner, 'code')
  assert.equal(r.json.dryRun, null)
  assert.deepEqual(r.json.problems, [])
  assert.match(r.json.code, /name: 'meetup'/)
  assert.equal((await call('PUT', `/v1/projects/${pid}/schema/owner`, { body: { owner: 'live' } })).status, 200)
})
