// WS-C (0.12): forms defined by the website's fields. Create (fields, HTML; dry run), validation that mirrors the
// frontend's rules, change a form, test submissions, the separe-admin skill's form examples (TES-517 C6: no built-in
// templates), MCP tools and the denied paths.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.SEPARE_SECRET_KEY = 'test-secret-key-0123456789abcdef-0123456789'
process.env.SEPARE_TRUSTED_PROXIES = 'loopback'

const { loadConfig } = await import('../src/config.ts')
const { App } = await import('../src/server/context.ts')
const { createHttpApp } = await import('../src/server/http.ts')
const { checkSchema } = await import('../src/schema/meta.ts')
const { formTypeFromInput, initialFormSettings, addForms, updateForm } = await import('../src/forms/create.ts')
/** The JSON blocks of the separe-admin skill's form examples: create_form arguments (with fields) and update_form arguments (with statuses). */
const examples = [...readFileSync(join(import.meta.dirname, '..', 'skills', 'separe-admin', 'references', 'form-examples.md'), 'utf8').matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => JSON.parse(m[1]))
const createExamples = examples.filter((x) => Array.isArray(x.fields))
const updateExamples = examples.filter((x) => Array.isArray(x.statuses))
const { fieldsFromHtml } = await import('../src/forms/html.ts')
const { setFormNotifier, logNotifier } = await import('../src/forms/notify.ts')

const dir = mkdtempSync(join(tmpdir(), 'separe-forms-create-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-forms-create'
const http = createHttpApp(app)
const notified: { to: string[]; type: string }[] = []
setFormNotifier({ notify: async (n) => { notified.push({ to: n.to, type: n.type }) } })
test.after(() => { rmSync(dir, { recursive: true, force: true }); setFormNotifier(logNotifier) })

let cookie = ''
let csrf = ''
let pid = ''
let ip = 1
async function call(method: string, path: string, opts: { body?: unknown; token?: string; anon?: boolean; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...opts.headers }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (!opts.anon && cookie) { headers.cookie = cookie; headers['x-csrf-token'] = csrf }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json }
}
const submit = (type: string, body: Record<string, unknown>) => call('POST', `/p/${pid}/v1/forms/production/${type}`, { anon: true, body, headers: { 'x-forwarded-for': `10.9.0.${ip++}` } })
const mcp = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const text = r.json.result?.content?.[0]?.text ?? ''
  let out: any
  try { out = JSON.parse(text) } catch { out = text }
  return { isError: !!r.json.result?.isError, out }
}

const CONTACT = {
  title: 'Contact requests',
  fields: [
    { name: 'name', type: 'string', title: 'Your name', required: true, max: 100 },
    { name: 'email', type: 'email', title: 'Email', required: true },
    { name: 'phone', type: 'phone', title: 'Phone' },
    { name: 'zip', type: 'string', title: 'ZIP', pattern: '[0-9]{5}' },
    { name: 'topic', type: 'select', title: 'Topic', options: ['sales', 'support'], required: true },
    { name: 'guests', type: 'number', title: 'Guests', min: 1, max: 8 },
    { name: 'message', type: 'text', title: 'Message', required: true, min: 10, max: 2000 },
    { name: 'consent', type: 'boolean', title: 'I agree to the privacy policy', consent: true },
  ],
  notify: ['sales@site.test'], origins: ['https://site.test/'],
}

test('setup', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-forms-create', email: 'owner@forms.test', password: 'password1234', projectName: 'Forms' } })
  assert.equal(s.status, 201)
  csrf = s.json.csrfToken
  pid = s.json.project.id
  // 0.17: this project has no repository: an admin takes the schema over for live editing (create_form, update_form).
  const live = await call('PUT', `/v1/projects/${pid}/schema/owner`, { body: { owner: 'live' } })
  assert.equal(live.status, 200, JSON.stringify(live.json))
})

test('the separe-admin skill form examples: valid private form types and settings; no fields, no form', () => {
  assert.deepEqual(createExamples.map((x) => x.typeName), ['lead', 'subscriber', 'quoteRequest', 'application', 'registration'])
  for (const x of createExamples) {
    const type = formTypeFromInput(x)
    assert.equal(type.visibility, 'private')
    assert.equal(type.form?.enabled, true)
    assert.ok(type.form?.honeypot && !type.fields.some((f) => f.name === type.form!.honeypot), 'honeypot is not a real field')
    assert.deepEqual(checkSchema({ types: [type] }), [], x.typeName)
  }
  assert.ok(updateExamples.every((u) => createExamples.some((x) => x.typeName === u.type)), 'every update_form names an example')
  // 0.17: retention is a form setting, not schema.
  const job = createExamples.find((x) => x.typeName === 'application')
  assert.equal(formTypeFromInput(job).form?.retentionDays, undefined)
  assert.equal(initialFormSettings(job).retentionDays, 180)
  assert.equal(initialFormSettings(createExamples.find((x) => x.typeName === 'subscriber')).retentionDays, undefined, 'subscribers are kept')
  assert.equal(initialFormSettings({ fields: [{ name: 'email', type: 'email' }] }).retentionDays, 365)
  assert.throws(() => formTypeFromInput({}), (e: any) => e.code === 'invalid_form_fields')
})

test('create a form from fields: dry run first, then save; the response has the endpoint and snippets', async () => {
  const dry = await call('POST', `/v1/projects/${pid}/forms`, { body: { ...CONTACT, dryRun: true } })
  assert.equal(dry.status, 200, JSON.stringify(dry.json))
  assert.equal(dry.json.saved, false)
  assert.equal(dry.json.types[0].name, 'contactRequests')
  assert.ok(!app.schemas.get(pid).get('contactRequests'), 'dry run saves nothing')
  const r = await call('POST', `/v1/projects/${pid}/forms`, { body: CONTACT })
  assert.equal(r.status, 201, JSON.stringify(r.json))
  assert.equal(r.json.saved, true)
  const e = r.json.endpoints[0]
  assert.equal(e.url, `http://cms.test/p/${pid}/v1/forms/production/contactRequests`)
  for (const k of ['html', 'fetch', 'server', 'next']) assert.ok(e.snippets[k].includes('contactRequests'), k)
  assert.match(e.snippets.html, /<select name="topic" required>/)
  assert.match(e.snippets.server, /SEPARE_FORMS_TOKEN/)
  assert.ok(r.json.warnings.some((w: any) => w.code === 'email_not_configured'))
  const t = app.schemas.get(pid).get('contactRequests')!
  assert.equal(t.visibility, 'private')
  assert.deepEqual(t.form?.origins, ['https://site.test'])
  assert.deepEqual(t.form?.notify, { emails: ['sales@site.test'] })
  assert.equal(t.form?.retentionDays, 365)
  // Saved through the normal schema path: a new schema version with the change list.
  const versions = await call('GET', `/v1/projects/${pid}/schema/versions`)
  assert.ok(versions.json.versions.some((v: any) => JSON.stringify(v).includes('contactRequests')))
})

test('validation mirrors the website rules, with readable field errors', async () => {
  const ok = { name: 'Ada', email: 'ada@site.test', topic: 'sales', message: 'Please call me back', consent: true }
  const good = await submit('contactRequests', { ...ok, phone: '+421 900 123 456', zip: '81101', guests: 2 })
  assert.equal(good.status, 201, JSON.stringify(good.json))
  const cases: [Record<string, unknown>, string, string][] = [
    [{ ...ok, email: 'nope' }, 'email', 'Email'],
    [{ ...ok, zip: '1234' }, 'zip', 'ZIP'],
    [{ ...ok, topic: 'other' }, 'topic', 'Topic'],
    [{ ...ok, message: 'short' }, 'message', 'Message'],
    [{ ...ok, guests: 9 }, 'guests', 'Guests'],
    [{ ...ok, phone: 'call me' }, 'phone', 'Phone'],
    [{ ...ok, name: 'x'.repeat(101) }, 'name', 'Your name'],
  ]
  for (const [body, path, field] of cases) {
    const r = await submit('contactRequests', body)
    assert.equal(r.status, 422, `${path}: ${JSON.stringify(r.json)}`)
    const d = r.json.error.details.find((x: any) => x.path === path)
    assert.ok(d, `${path}: ${JSON.stringify(r.json.error.details)}`)
    assert.equal(d.field, field)
    assert.ok(d.message.length > 3)
  }
  const missing = await submit('contactRequests', { email: 'ada@site.test', consent: true, topic: 'sales', message: 'Hello there, world' })
  assert.equal(missing.status, 422)
  assert.ok(missing.json.error.details.some((d: any) => d.path === 'name'))
  const noConsent = await submit('contactRequests', { ...ok, consent: false })
  assert.equal(noConsent.json.error.code, 'consent_required')
})

test('clear errors: taken name (with a free suggestion), bad fields, bad type name', async () => {
  const taken = await call('POST', `/v1/projects/${pid}/forms`, { body: CONTACT })
  assert.equal(taken.status, 409)
  assert.equal(taken.json.error.code, 'form_type_exists')
  assert.equal(taken.json.error.details.suggestion, 'contactRequests2')
  assert.match(taken.json.error.hint, /contactRequests2/)
  const bad = await call('POST', `/v1/projects/${pid}/forms`, { body: { title: 'X', fields: [{ name: 'first-name', type: 'string' }, { name: 'a', type: 'select' }, { name: 'b', type: 'string', pattern: '(' }, { name: 'c', type: 'string', consent: true }] } })
  assert.equal(bad.status, 400)
  assert.equal(bad.json.error.code, 'invalid_form_fields')
  assert.deepEqual(bad.json.error.details.map((d: any) => d.path), ['fields[0].name', 'fields[1].options', 'fields[2].pattern', 'fields[3].consent'])
  assert.ok(bad.json.error.hint)
  const name = await call('POST', `/v1/projects/${pid}/forms`, { body: { typeName: 'Bad-Name', fields: [{ name: 'email', type: 'email' }] } })
  assert.equal(name.json.error.code, 'invalid_type_name')
  const noFields = await call('POST', `/v1/projects/${pid}/forms`, { body: { title: 'Contact' } })
  assert.equal(noFields.json.error.code, 'invalid_form_fields') // TES-517 C6: no templates to fall back on
})

test('create from pasted HTML markup', async () => {
  const html = `<form action="/api/signup"><label for="e">Email address</label><input id="e" type="email" name="email" required>
    <input name="first-name" maxlength="50"><select name="plan"><option value="">Pick</option><option value="free">Free</option><option value="pro">Pro</option></select>
    <label><input type="checkbox" name="optin" required> Send me news</label><input name="website" tabindex="-1"><button>Go</button></form>`
  const parsed = fieldsFromHtml(html)
  assert.deepEqual(parsed.fields.map((f) => [f.name, f.type]), [['email', 'email'], ['firstName', 'string'], ['plan', 'select'], ['optin', 'boolean']])
  assert.equal(parsed.fields[0].title, 'Email address')
  assert.deepEqual(parsed.fields[2].options, ['free', 'pro'])
  assert.equal(parsed.fields[3].consent, true)
  assert.ok(parsed.notes.some((n) => n.includes('firstName')))
  const fromHtml = await call('POST', `/v1/projects/${pid}/forms/from-html`, { body: { html } })
  assert.equal(fromHtml.status, 200)
  const r = await call('POST', `/v1/projects/${pid}/forms`, { body: { title: 'Signups', html } })
  assert.equal(r.status, 201, JSON.stringify(r.json))
  assert.ok(r.json.notes.length)
  assert.equal(r.json.types[0].name, 'signups')
})

test('the skill examples through addForms and updateForm (the agent path)', async () => {
  const quote = createExamples.find((x) => x.typeName === 'quoteRequest')
  const newsletter = createExamples.find((x) => x.typeName === 'subscriber')
  const r = await addForms(app, pid, [newsletter, { ...quote, notify: ['q@site.test'] }], { userId: null })
  assert.equal(r.saved, true)
  assert.deepEqual(r.endpoints.map((e) => e.type), ['subscriber', 'quoteRequest'])
  assert.ok(app.schemas.get(pid).get('quoteRequest')?.form?.maxFiles === 1)
  for (const u of updateExamples.filter((x) => ['subscriber', 'quoteRequest'].includes(x.type))) {
    const { type, ...rest } = u
    const out = updateForm(app, pid, type, rest, { userId: null })
    assert.deepEqual(out.settings.statuses?.map((x) => x.value), rest.statuses.map((x: { value: string }) => x.value), type)
  }
})

test('change a form: the whole field list adds, changes and removes fields (dry run first)', async () => {
  const before = (await call('GET', `/v1/projects/${pid}/forms/contactRequests`)).json.fields as { name: string }[]
  const fields = [...before.filter((f) => f.name !== 'zip').map((f) => (f.name === 'guests' ? { name: 'guests', type: 'number', title: 'Guests', min: 1, max: 20 } : f)), { name: 'company', type: 'string', title: 'Company' }]
  const dry = await call('PATCH', `/v1/projects/${pid}/forms/contactRequests`, { body: { dryRun: true, fields } })
  assert.equal(dry.status, 200, JSON.stringify(dry.json))
  assert.equal(dry.json.saved, false)
  assert.ok(dry.json.fields.some((f: any) => f.name === 'company'))
  assert.ok(app.schemas.get(pid).get('contactRequests')!.fields.some((f) => f.name === 'zip'), 'dry run saves nothing')
  const r = await call('PATCH', `/v1/projects/${pid}/forms/contactRequests`, { body: { fields, notify: [] } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.equal(r.json.saved, true)
  const t = app.schemas.get(pid).get('contactRequests')!
  assert.ok(!t.fields.some((f) => f.name === 'zip') && t.fields.some((f) => f.name === 'company'))
  assert.equal(t.form?.notify, undefined)
  assert.equal((await submit('contactRequests', { name: 'B', email: 'b@site.test', topic: 'support', message: 'Twenty guests please', guests: 20, consent: true })).status, 201)
  const get = await call('GET', `/v1/projects/${pid}/forms/contactRequests`)
  assert.equal(get.status, 200)
  assert.deepEqual(get.json.fields.find((f: any) => f.name === 'guests'), { name: 'guests', type: 'number', title: 'Guests', min: 1, max: 20 })
  assert.deepEqual(get.json.fields.find((f: any) => f.name === 'phone')?.type, 'phone')
  assert.deepEqual(get.json.fields.find((f: any) => f.name === 'topic')?.options, ['sales', 'support'])
  // 0.121: `form` is the schema's part and `settings` the operational part; nothing is listed twice.
  assert.equal(get.json.form.enabled, true)
  for (const k of ['notify', 'statuses', 'rateLimit', 'retentionDays', 'origins']) assert.ok(!(k in get.json.form), `form.${k} is a setting`)
  // An unknown key is refused (fields is the one way to change fields), with the keys it takes.
  const unknown = await call('PATCH', `/v1/projects/${pid}/forms/contactRequests`, { body: { removeFields: ['phone'] } })
  assert.equal(unknown.status, 400)
  assert.equal(unknown.json.error.code, 'bad_request')
  assert.ok(unknown.json.error.details.known.includes('fields') && unknown.json.error.hint)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/forms/nothing`, { body: {} })).json.error.code, 'form_not_found')
})

test('test submission: real pipeline, marked as a test, notifies', async () => {
  await call('PATCH', `/v1/projects/${pid}/forms/contactRequests`, { body: { notify: ['sales@site.test'] } })
  notified.length = 0
  const r = await call('POST', `/p/${pid}/v1/forms/production/contactRequests/test`, { body: {} })
  assert.equal(r.status, 201, JSON.stringify(r.json))
  const doc = app.store.load(app.dataset(app.project(pid), 'production')).get(r.json.id)!
  assert.equal((doc._submission as any).test, true)
  assert.equal((doc._submission as any).via, 'api')
  assert.equal((doc._submission as any).status, 'new')
  assert.equal(notified.length, 1)
  // Required file fields get a sample PDF.
  const cv = await addForms(app, pid, [createExamples.find((x) => x.typeName === 'application')], { userId: null })
  assert.equal(cv.saved, true)
  const a = await call('POST', `/p/${pid}/v1/forms/production/application/test`, { body: {} })
  assert.equal(a.status, 201, JSON.stringify(a.json))
  // Your own values are validated like a visitor's.
  const bad = await call('POST', `/p/${pid}/v1/forms/production/contactRequests/test`, { body: { fields: { email: 'x' } } })
  assert.equal(bad.status, 422)
  const summary = await call('GET', `/p/${pid}/v1/forms/production`)
  assert.ok(summary.json.unread >= 2)
  assert.ok(summary.json.forms.find((f: any) => f.type === 'contactRequests').latest)
})

test('denied: read-only tokens and anonymous callers cannot create, change or test forms', async () => {
  const t = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 'reader', permissions: ['content:read'], types: { read: null } } })
  const reader = t.json.secret
  const create = await call('POST', `/v1/projects/${pid}/forms`, { token: reader, body: CONTACT })
  assert.equal(create.status, 403)
  const patch = await call('PATCH', `/v1/projects/${pid}/forms/contactRequests`, { token: reader, body: { title: 'Contact' } })
  assert.equal(patch.status, 403)
  const testSub = await call('POST', `/p/${pid}/v1/forms/production/contactRequests/test`, { token: reader, body: {} })
  assert.equal(testSub.status, 403)
  for (const [m, p] of [['POST', `/v1/projects/${pid}/forms`], ['GET', `/v1/projects/${pid}/forms/contactRequests`], ['POST', `/p/${pid}/v1/forms/production/contactRequests/test`]] as const) {
    const r = await call(m, p, { anon: true, body: m === 'POST' ? CONTACT : undefined })
    assert.ok(r.status === 401 || r.status === 403, `${m} ${p}: ${r.status}`)
  }
  // A write-only token can submit, but gets no form tools and cannot send tests.
  const wo = (await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 'site', permissions: ['content:create'], types: { read: ['*'], write: ['contactRequests'] } } })).json.secret
  assert.equal((await call('POST', `/p/${pid}/v1/forms/production/contactRequests/test`, { token: wo, body: {} })).status, 403)
  const list = await call('POST', '/mcp?toolsets=all', { token: wo, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  assert.deepEqual(list.json.result.tools, [])
})

test('MCP: create_form (dry run, then save), get_form, update_form, send_test_submission', async () => {
  const t = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 'agent', permissions: ['content:read', 'content:write', 'content:publish', 'schema:write', 'content:private-fields'], types: { read: null } } }) // TES-865: test submissions are submissions
  const tok = t.json.secret
  const tools = (await call('POST', '/mcp?toolsets=all', { token: tok, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json.result.tools
  for (const n of ['create_form', 'update_form', 'get_form', 'send_test_submission']) {
    const tool = tools.find((x: any) => x.name === n)
    assert.ok(tool, n)
    assert.ok(tool.annotations && tool.title, n)
  }
  const fields = [{ name: 'email', type: 'email', required: true }, { name: 'company', type: 'string', min: 2 }]
  const dry = await mcp(tok, 'create_form', { title: 'Demo requests', fields, dryRun: true })
  assert.equal(dry.isError, false, JSON.stringify(dry.out))
  assert.equal(dry.out.saved, false)
  assert.ok(dry.out.endpoints[0].snippets.fetch)
  const saved = await mcp(tok, 'create_form', { title: 'Demo requests', fields })
  assert.equal(saved.out.saved, true)
  const got = await mcp(tok, 'get_form', { type: 'demoRequests' })
  assert.deepEqual(got.out.fields.map((f: any) => f.name), ['email', 'company'])
  const upd = await mcp(tok, 'update_form', { type: 'demoRequests', fields: [...got.out.fields, { name: 'size', type: 'select', options: ['1-10', '11-50'] }] })
  assert.equal(upd.out.saved, true, JSON.stringify(upd.out))
  assert.deepEqual(upd.out.fields.map((f: any) => f.name), ['email', 'company', 'size'])
  assert.equal(typeof upd.out.endpoint, 'string')
  // TES-324: the notification flags are tool arguments too.
  // TES-1032: a person adds the addresses; an agent's new one waits for approval (test/agent-boundaries.test.ts).
  const held = await mcp(tok, 'update_form', { type: 'demoRequests', notify: ['demo@site.test'] })
  assert.equal(held.out.status, 'approval_required', JSON.stringify(held.out))
  const added = await call('PATCH', `/v1/projects/${pid}/forms/demoRequests`, { body: { notify: ['demo@site.test'] } })
  assert.equal(added.status, 200, JSON.stringify(added.json))
  const flags = await mcp(tok, 'update_form', { type: 'demoRequests', notify: ['demo@site.test'], notifyIncludeData: false, notifyWebhook: false })
  assert.equal(flags.isError, false, JSON.stringify(flags.out))
  assert.deepEqual(app.project(pid).settings.forms!.demoRequests.notify, { emails: ['demo@site.test'], includeData: false, webhook: false })
  // TES-532 (owner): notify also takes the shape get_form returns ({ emails, includeData?, webhook? }), over MCP and HTTP.
  const current = (await mcp(tok, 'get_form', { type: 'demoRequests' })).out.settings.notify
  assert.deepEqual(current, { emails: ['demo@site.test'], includeData: false, webhook: false })
  const round = await mcp(tok, 'update_form', { type: 'demoRequests', notify: { ...current } })
  assert.equal(round.isError, false, JSON.stringify(round.out))
  assert.deepEqual(app.project(pid).settings.forms!.demoRequests.notify, { emails: ['demo@site.test'], includeData: false, webhook: false })
  const viaHttp = await call('PATCH', `/v1/projects/${pid}/forms/demoRequests`, { body: { notify: { emails: ['ops@site.test'], includeData: true } } })
  assert.equal(viaHttp.status, 200, JSON.stringify(viaHttp.json))
  assert.deepEqual(app.project(pid).settings.forms!.demoRequests.notify, { emails: ['ops@site.test'], webhook: false }, 'includeData: true is the default; webhook kept')
  const both = await call('PATCH', `/v1/projects/${pid}/forms/demoRequests`, { token: tok, body: { notify: { emails: ['ops@site.test'], webhook: false }, notifyWebhook: true } })
  assert.equal(both.status, 200, JSON.stringify(both.json))
  assert.deepEqual(app.project(pid).settings.forms!.demoRequests.notify, { emails: ['ops@site.test'] }, 'the flat flag wins over the object key')
  const badShape = await call('PATCH', `/v1/projects/${pid}/forms/demoRequests`, { token: tok, body: { notify: { emails: 'ops@site.test', extra: 1 } } })
  assert.equal(badShape.status, 400, JSON.stringify(badShape.json))
  const cleared = await mcp(tok, 'update_form', { type: 'demoRequests', notify: [], notifyWebhook: false })
  assert.equal(cleared.isError, false, JSON.stringify(cleared.out))
  assert.deepEqual(app.project(pid).settings.forms!.demoRequests.notify, { webhook: false })
  assert.equal((await call('PATCH', `/v1/projects/${pid}/forms/demoRequests`, { body: { notify: { emails: ['ops@site.test'] } } })).status, 200)
  const nulled = await call('PATCH', `/v1/projects/${pid}/forms/demoRequests`, { token: tok, body: { notify: null } })
  assert.equal(nulled.status, 200, JSON.stringify(nulled.json))
  assert.deepEqual(app.project(pid).settings.forms!.demoRequests.notify, { webhook: false }, 'null removes the addresses, as the guide says')
  const created = await mcp(tok, 'create_form', { title: 'Quiet form', fields, notifyWebhook: false, dryRun: true })
  assert.deepEqual(created.out.settings?.quietForm?.notify, { webhook: false }, JSON.stringify(created.out))
  const sent = await mcp(tok, 'send_test_submission', { type: 'demoRequests' })
  assert.equal(sent.isError, false, JSON.stringify(sent.out))
  assert.ok(sent.out.id)
  // A content:read agent sees the read tools only.
  const r = (await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 'ro', permissions: ['content:read'] } })).json.secret
  const names = (await call('POST', '/mcp?toolsets=all', { token: r, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json.result.tools.map((x: any) => x.name)
  assert.ok(names.includes('get_form') && !names.includes('create_form') && !names.includes('update_form') && !names.includes('send_test_submission'))
  const denied = await mcp(r, 'create_form', { title: 'X', fields })
  assert.equal(denied.isError, true)
})
