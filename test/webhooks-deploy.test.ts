// C4 (TES-517): deploy hooks are webhooks. debounceSeconds folds a burst of changes into one delivery; presets fill in
// Vercel, Netlify, Cloudflare Pages and GitHub repository dispatch; GET …/hooks/deliveries lists every webhook's
// deliveries for the dashboard widget (admins only).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { applyPreset } from '../src/webhooks/presets.ts'

// No DNS lookups for the hook hosts (the outbound guard is tested elsewhere): the suite stays offline.
process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1'
const dir = mkdtempSync(join(tmpdir(), 'separe-webhooks-deploy-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-deploy'
const http = createHttpApp(app)
let cookie = '', csrf = '', pid = ''
test.after(() => rmSync(dir, { recursive: true, force: true }))

async function call(method: string, path: string, body?: unknown, token?: string) {
  const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : { cookie, 'x-csrf-token': csrf }
  if (body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json }
}
const actions = (list: unknown[]) => call('POST', `/p/${pid}/v1/data/actions/production`, { actions: list })
const rows = (hookId: string) => app.admin.db.prepare('SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY created_at, rowid').all(hookId) as Record<string, any>[]
const publish = (id: string, title: string) => actions([
  { actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'post', title } },
  { actionType: 'sanity.action.document.publish', publishedId: id },
])

test('setup', async () => {
  const s = await call('POST', '/v1/auth/setup', { setupToken: 'setup-deploy', email: 'owner@test.dev', password: 'password1234', projectName: 'Deploys' })
  assert.equal(s.status, 201)
  csrf = s.json.csrfToken
  pid = s.json.project.id
  const schema = await call('POST', `/v1/projects/${pid}/schema/deploy`, { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } })
  assert.equal(schema.status, 200, JSON.stringify(schema.json))
})

test('presets: the provider URL is checked; GitHub dispatch gets its URL, token header and body', async () => {
  const vercel = await call('POST', `/v1/projects/${pid}/hooks`, { preset: 'vercel', url: 'https://api.vercel.com/v1/integrations/deploy/prj_1/abc' })
  assert.equal(vercel.status, 201, JSON.stringify(vercel.json))
  assert.equal(vercel.json.hook.name, 'Vercel')
  assert.equal(vercel.json.hook.debounceSeconds, 30)
  assert.deepEqual(vercel.json.hook.events, ['published', 'unpublished', 'deleted'])
  const wrong = await call('POST', `/v1/projects/${pid}/hooks`, { preset: 'netlify', url: 'https://api.vercel.com/v1/integrations/deploy/x' })
  assert.equal(wrong.status, 400)
  assert.match(wrong.json.error.message, /api\.netlify\.com/)
  assert.ok(wrong.json.error.hint)
  const unknown = await call('POST', `/v1/projects/${pid}/hooks`, { preset: 'heroku', url: 'https://example.com/x' })
  assert.equal(unknown.status, 400)
  assert.equal((await call('POST', `/v1/projects/${pid}/hooks`, { url: 'https://example.com/x', repo: 'a/b' })).status, 400, 'repo without the GitHub preset')

  const gh = await call('POST', `/v1/projects/${pid}/hooks`, { preset: 'github-dispatch', repo: 'acme/site', token: 'github_pat_0123456789', eventType: 'cms', debounceSeconds: 10 })
  assert.equal(gh.status, 201, JSON.stringify(gh.json))
  assert.equal(gh.json.hook.url, 'https://api.github.com/repos/acme/site/dispatches')
  assert.equal(gh.json.hook.debounceSeconds, 10, 'the caller wins over the preset')
  assert.deepEqual(gh.json.hook.headers.sort(), ['Accept', 'Authorization', 'X-GitHub-Api-Version'])
  assert.ok(!JSON.stringify(gh.json).includes('github_pat_0123456789'), 'the token is write-only')
  const stored = app.admin.hook(pid, gh.json.hook.id)!
  assert.equal(stored.headers.Authorization, 'Bearer github_pat_0123456789')
  assert.equal(stored.projection, '{"event_type": "cms", "client_payload": {"_id": _id, "_type": _type}}')
  assert.equal((await call('POST', `/v1/projects/${pid}/hooks`, { preset: 'github-dispatch', repo: 'not a repo', token: 'github_pat_0123456789' })).status, 400)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/hooks/${gh.json.hook.id}`, { preset: 'vercel' })).status, 400, 'presets apply on create only')
  for (const h of [vercel.json.hook, gh.json.hook]) await call('DELETE', `/v1/projects/${pid}/hooks/${h.id}`)
})

test('applyPreset leaves a body without a preset alone', () => {
  const b = { url: 'https://example.com/x', name: 'x' }
  assert.equal(applyPreset(b), b)
})

test('debounceSeconds: a burst of publishes is one delivery with the last change, sent after the wait', async () => {
  const bad = await call('POST', `/v1/projects/${pid}/hooks`, { url: 'https://example.com/build', debounceSeconds: -1 })
  assert.equal(bad.status, 400)
  assert.equal((await call('POST', `/v1/projects/${pid}/hooks`, { url: 'https://example.com/build', debounceSeconds: 3601 })).status, 400)
  const hook = (await call('POST', `/v1/projects/${pid}/hooks`, { name: 'Build', url: 'https://example.com/build', debounceSeconds: 60, projection: '{_id, title}' })).json.hook
  assert.equal(hook.debounceSeconds, 60)
  const before = Date.now()
  assert.equal((await publish('a', 'First')).status, 200)
  assert.equal((await publish('b', 'Second')).status, 200)
  assert.equal((await publish('c', 'Third')).status, 200)
  const list = rows(hook.id)
  assert.equal(list.length, 1, 'three publishes, one delivery')
  assert.equal(list[0].document_id, 'c')
  assert.deepEqual(JSON.parse(list[0].body), { _id: 'c', title: 'Third', _operation: 'published' })
  assert.ok(Date.parse(list[0].next_attempt_at) >= before + 59_000, 'it waits for more changes')
  assert.ok(!app.admin.dueDeliveries().some((d) => d.id === list[0].id), 'not due while it waits')

  // Once it is due (or a worker holds it), a new change is a new delivery: nothing is folded into a request in flight.
  app.admin.db.prepare('UPDATE webhook_deliveries SET next_attempt_at = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), list[0].id)
  assert.equal((await publish('d', 'Fourth')).status, 200)
  assert.equal(rows(hook.id).length, 2)

  // PATCH changes the wait; 0 sends every change on its own.
  assert.equal((await call('PATCH', `/v1/projects/${pid}/hooks/${hook.id}`, { debounceSeconds: 0 })).json.hook.debounceSeconds, 0)
  assert.equal((await publish('e', 'Fifth')).status, 200)
  assert.equal((await publish('f', 'Sixth')).status, 200)
  assert.equal(rows(hook.id).length, 4)
})

test('GET …/hooks/deliveries: every webhook of the project, newest first, with the webhook name and the time it goes out; admins only', async () => {
  const other = (await call('POST', `/v1/projects/${pid}/hooks`, { name: 'Other', url: 'https://example.com/other', debounceSeconds: 120 })).json.hook
  assert.equal((await publish('g', 'Seventh')).status, 200)
  const r = await call('GET', `/v1/projects/${pid}/hooks/deliveries?pageSize=50`)
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.ok(r.json.total >= 5)
  const names = new Set(r.json.deliveries.map((d: any) => d.webhookName))
  assert.ok(names.has('Build') && names.has('Other'))
  const waiting = r.json.deliveries.find((d: any) => d.webhookId === other.id)
  assert.equal(waiting.status, 'pending')
  assert.ok(Date.parse(waiting.nextAttemptAt) > Date.now())
  // Denied: a content token is not an admin.
  const { secret } = app.admin.createToken({ projectId: pid, label: 'reader', permissions: ['content:read'] })
  const denied = await call('GET', `/v1/projects/${pid}/hooks/deliveries`, undefined, secret)
  assert.equal(denied.status, 403)
})
