// Forms defined in code. defineForm mapping, deploy (0.17: the schema owner decides the fields; operational settings
// live in the project settings and stay editable), the browser validator agreeing with the server, `schema pull`
// writing defineForm (TES-308), typegen, and the desk without a Submissions screen group.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.SEPARE_SECRET_KEY = 'test-secret-key-0123456789abcdef-0123456789'
process.env.SEPARE_TRUSTED_PROXIES = 'loopback'

const { loadConfig } = await import('../src/config.ts')
const { App } = await import('../src/server/context.ts')
const { createHttpApp } = await import('../src/server/http.ts')
const { defineForm, validateForm, checkFieldSpecs, fieldFromSpec } = await import('../sdk/forms.js')
const schemaModule = await import('../sdk/schema.js')
const { defineSchema } = schemaModule
const { schemaToCode } = await import('../src/schema/code.ts')
const { generateTypes } = await import('../src/schema/typegen.ts')
const { defaultStructure } = await import('../src/structure/defaults.ts')
const { setFormNotifier, logNotifier } = await import('../src/forms/notify.ts')

const dir = mkdtempSync(join(tmpdir(), 'separe-forms-code-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-forms-code'
const http = createHttpApp(app)
setFormNotifier({ notify: async () => {} })
test.after(() => { rmSync(dir, { recursive: true, force: true }); setFormNotifier(logNotifier) })

let cookie = ''
let csrf = ''
let pid = ''
let ip = 1
async function call(method: string, path: string, opts: { body?: unknown; token?: string; anon?: boolean } = {}) {
  const headers: Record<string, string> = { 'x-forwarded-for': `10.7.0.${ip++ % 250}` }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (!opts.anon && cookie) { headers.cookie = cookie; headers['x-csrf-token'] = csrf }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json, headers: res.headers }
}
const submit = (type: string, body: Record<string, unknown>) => call('POST', `/p/${pid}/v1/forms/production/${type}`, { anon: true, body })

const contact = defineForm({
  name: 'contact', title: 'Contact requests',
  fields: [
    { name: 'name', type: 'string', title: 'Your name', required: true, max: 20 },
    { name: 'email', type: 'email', required: true },
    { name: 'phone', type: 'phone' },
    { name: 'zip', type: 'string', pattern: '[0-9]{5}' },
    { name: 'topic', type: 'select', required: true, options: ['sales', 'support'] },
    { name: 'guests', type: 'number', min: 1, max: 8 },
    { name: 'site', type: 'url' },
    { name: 'day', type: 'date' },
    { name: 'message', type: 'text', required: true, min: 5, max: 200 },
    { name: 'consent', type: 'boolean', title: 'I agree', consent: true },
    { name: 'internalNote', type: 'text', readOnly: true },
  ],
})

test('defineForm: a private document type with the form enabled; shorthand mapped like create_form', () => {
  assert.equal((schemaModule as Record<string, unknown>).defineForm, undefined, 'defineForm has one home: separe/forms (TES-517)')
  assert.equal(contact.type, 'document')
  assert.equal(contact.visibility, 'private')
  assert.equal(contact.title, 'Contact requests')
  assert.deepEqual(contact.form, { enabled: true, honeypot: 'website' })
  const by = Object.fromEntries(contact.fields.map((f: any) => [f.name, f]))
  assert.deepEqual(by.name, fieldFromSpec({ name: 'name', type: 'string', title: 'Your name', required: true, max: 20 }))
  assert.deepEqual(by.email.validation, { required: true })
  assert.equal(by.phone.type, 'string')
  assert.equal(by.phone.options.inputType, 'tel')
  assert.equal(by.zip.validation.regex, '^(?:[0-9]{5})$')
  assert.deepEqual(by.topic.options, { list: ['sales', 'support'] })
  assert.deepEqual(by.consent.options, { consent: true, consentText: 'I agree' })
  assert.equal(by.internalNote.readOnly, true, 'full fields pass through')
  assert.deepEqual(contact.preview, { select: { title: 'name', subtitle: 'email' } })
  // The output is the server's schema format, valid as is.
  assert.deepEqual(defineSchema({ types: [contact] }).types[0], contact)
  assert.throws(() => defineForm({ name: 'Contact', fields: [{ name: 'a', type: 'string' }] } as never), /must match/)
  assert.throws(() => defineForm({ name: 'c', fields: [] } as never), /non-empty/)
  assert.throws(() => defineForm({ name: 'c', fields: [{ name: 'a', type: 'select' }] } as never), /options/)
  assert.throws(() => defineForm({ name: 'c', fields: [{ name: 'a', type: 'string' }], forms: [] } as never), /unknown key "forms"/)
  // 0.17: operational settings are not code.
  for (const k of ['notify', 'origins', 'retentionDays', 'statuses', 'captcha', 'rateLimit', 'successRedirect', 'errorRedirect']) {
    assert.throws(() => defineForm({ name: 'c', fields: [{ name: 'a', type: 'string' }], [k]: [] } as never), /is a form setting, not code/, k)
  }
  assert.throws(() => defineForm({ name: 'c', fields: [{ name: 'a', type: 'string' }], notfy: [] } as never), /unknown key "notfy"/)
  assert.throws(() => defineForm({ name: 'c', fields: [{ name: 'a', type: 'string' }, { name: 'a', type: 'text' }] } as never), /duplicate field/)
  assert.deepEqual(checkFieldSpecs([{ name: '_page', type: 'string' }]).map((i: any) => i.path), ['fields[0].name'])
})

test('setup', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-forms-code', email: 'owner@code.test', password: 'password1234', projectName: 'Code' } })
  assert.equal(s.status, 201)
  csrf = s.json.csrfToken
  pid = s.json.project.id
  app.admin.addCors(pid, 'https://site.test', false)
})

test('deploy: the code owns the fields; settings are project settings, editable while the code owns the schema', async () => {
  const r = app.schemas.save(pid, defineSchema({ types: [contact] }) as never, { author: 'cli', via: 'code' })
  assert.ok(r.saved)
  assert.equal(r.owner, 'code')
  assert.equal(app.schemas.get(pid).get('contact')!.visibility, 'private')
  // Settings change at any time (no schema write) …
  const ok = await call('PATCH', `/v1/projects/${pid}/forms/contact`, { body: { origins: ['https://site.test'], notify: ['sales@site.test'], retentionDays: 90 } })
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  assert.deepEqual(ok.json.changes, [])
  assert.deepEqual(app.project(pid).settings.forms!.contact, { origins: ['https://site.test'], notify: { emails: ['sales@site.test'] }, retentionDays: 90 })
  assert.equal(app.schemas.get(pid).def.types.find((t) => t.name === 'contact')!.form!.retentionDays, undefined, 'never stored in the schema')
  assert.equal(app.schemas.get(pid).get('contact')!.form!.retentionDays, 90, 'merged into the form on read')
  // … invalid settings are refused with paths …
  const bad = await call('PATCH', `/v1/projects/${pid}/forms/contact`, { body: { rateLimit: { perMinute: 0 } } })
  assert.equal(bad.status, 400)
  assert.equal(bad.json.error.code, 'invalid_form_settings')
  // … and the fields, title and enabled follow the schema owner.
  for (const body of [{ fields: [{ name: 'extra', type: 'string' }] }, { title: 'Renamed' }, { enabled: false }]) {
    const no = await call('PATCH', `/v1/projects/${pid}/forms/contact`, { body })
    assert.equal(no.status, 409)
    assert.equal(no.json.error.code, 'schema_managed_in_code')
    assert.match(no.json.error.hint, /separe schema deploy/)
  }
  // Settings in the schema are refused (they belong to the project).
  assert.throws(() => app.schemas.save(pid, { types: [{ ...contact, form: { enabled: true, notify: { emails: ['x@site.test'] } } }] } as never, { author: 'cli', via: 'code' }),
    (e: any) => e.code === 'invalid_schema' && e.details.some((d: any) => d.path === 'types[0].form.notify' && /form setting/.test(d.message)))
  // A second deploy (same code) keeps the settings and reports no changes.
  assert.deepEqual(app.schemas.save(pid, defineSchema({ types: [contact] }) as never, { author: 'cli', via: 'code', dryRun: true }).changes, [])
  assert.equal(app.schemas.get(pid).get('contact')!.form!.origins![0], 'https://site.test')
  // get_form shows the settings and the owner.
  const got = await call('GET', `/v1/projects/${pid}/forms/contact`)
  assert.equal(got.json.owner, 'code')
  assert.equal(got.json.settings.retentionDays, 90)
  // TES-308: schema pull writes defineForm (the shorthand where it round-trips), and it deploys back unchanged.
  const code = schemaToCode(app.schemas.get(pid).def)
  assert.match(code, /import \{ defineField, defineSchema, defineType \} from 'separe\/schema'\nimport \{ defineForm \} from 'separe\/forms'\n/)
  assert.match(code, /defineForm\(\{\n    name: 'contact',/)
  assert.match(code, /\{ name: 'phone', type: 'phone', title: 'Phone' \}/)
  assert.ok(!/visibility|honeypot/.test(code.slice(code.indexOf('defineForm({'))), code)
  const served = await call('GET', `/v1/projects/${pid}/schema/code?type=contact`)
  assert.equal(served.status, 200)
  assert.match(served.json, /defineForm\(\{/)
})

// The same input checked in the browser (validateForm) and by the server: the same codes per field.
const CASES: [string, Record<string, unknown>][] = [
  ['valid', { name: 'Ada', email: 'ada@site.test', topic: 'sales', message: 'Hello there', consent: true }],
  ['form strings', { name: 'Ada', email: ' mailto:ada@site.test ', topic: 'sales', message: 'Hello there', consent: 'on', guests: '3', day: '2026-12-01T10:00:00Z' }],
  ['missing required', { email: 'ada@site.test', topic: 'sales', consent: true }],
  ['bad shapes', { name: 'Ada', email: 'not-an-email', topic: 'other', message: 'Hello there', consent: true, site: 'nope', day: '2026-13-45' }],
  ['bounds and pattern', { name: 'A very long name over twenty', email: 'ada@site.test', topic: 'sales', message: 'Hey', consent: true, zip: '12ab', guests: 9, phone: 'call me' }],
  ['number below min', { name: 'Ada', email: 'ada@site.test', topic: 'support', message: 'Hello there', consent: true, guests: 0 }],
]

test('validateForm agrees with the server on the same cases (codes per field)', async () => {
  for (const [label, values] of CASES) {
    const local = validateForm(contact, values)
    const r = await submit('contact', values)
    const server = r.status === 201 ? [] : (r.json.error.details as { path: string; code: string }[]).map((d) => `${d.path}:${d.code}`).sort()
    assert.deepEqual(local.errors.map((e: any) => `${e.path}:${e.code}`).sort(), server, `${label}: ${JSON.stringify(r.json)}`)
    assert.equal(local.valid, r.status === 201, label)
    if (r.status !== 201) {
      // The same messages, so a page shows the server's 422 and the browser's check the same way.
      for (const d of r.json.error.details) assert.equal(local.errors.find((e: any) => e.path === d.path && e.code === d.code)?.message, d.message, `${label} ${d.path}`)
    }
  }
  // Consent and unknown inputs: the server stops at the first such problem; the browser lists them per field.
  const noConsent = validateForm(contact, { name: 'Ada', email: 'ada@site.test', topic: 'sales', message: 'Hello there' })
  assert.deepEqual(noConsent.errors.map((e: any) => e.code), ['consent_required'])
  assert.equal((await submit('contact', { name: 'Ada', email: 'ada@site.test', topic: 'sales', message: 'Hello there' })).json.error.code, 'consent_required')
  const extra = validateForm(contact, { ...CASES[0][1], hacker: 1, website: '', _page: '/x' })
  assert.deepEqual(extra.errors.map((e: any) => `${e.path}:${e.code}`), ['hacker:unknown_field'])
  assert.equal((await submit('contact', { ...CASES[0][1], hacker: 1 })).json.error.code, 'unknown_field')
  // FormData (a browser form or a server action) and the coerced values.
  const fd = new FormData()
  for (const [k, v] of Object.entries({ name: 'Ada', email: 'ada@site.test', topic: 'sales', message: 'Hello there', consent: 'on', guests: '2' })) fd.append(k, v)
  fd.append('$ACTION_ID_1', '')
  const viaFd = validateForm(contact, fd)
  assert.equal(viaFd.valid, true, JSON.stringify(viaFd.errors))
  assert.deepEqual(viaFd.values, { name: 'Ada', email: 'ada@site.test', topic: 'sales', message: 'Hello there', consent: true, guests: 2 })
  assert.equal(validateForm(contact, { ...CASES[2][1] }).fieldErrors.name, 'Required')
})

test('SDK: client.forms.submit posts to the form; 422 details have the validateForm shape', async () => {
  const { createClient } = await import('../sdk/index.js')
  const fetchImpl = (url: string | URL | Request, init?: RequestInit) => http.request(String(url), init)
  const orig = globalThis.fetch
  globalThis.fetch = fetchImpl as typeof fetch
  try {
    const client = createClient({ apiHost: 'http://cms.test', projectId: pid, dataset: 'production' })
    // This test's "contact" differs from the demo's (whose generated types augment SepareForms in the typecheck): untyped name.
    const contactName: string = 'contact'
    const ok = await client.forms.submit(contactName, { name: 'Sdk', email: 'sdk@site.test', topic: 'sales', message: 'From the SDK', consent: true })
    assert.equal(ok.ok, true)
    await assert.rejects(client.forms.submit(contactName, { name: 'Sdk', email: 'bad', topic: 'sales', message: 'From the SDK', consent: true }),
      (e: any) => e.status === 422 && e.details.some((d: any) => d.path === 'email' && d.code === 'invalid_email' && d.field === 'Email'))
  } finally { globalThis.fetch = orig }
})

test('typegen: a <Name>Submission type per form and the SepareForms map for client.forms.submit', () => {
  const ts = generateTypes(app.schemas.get(pid).def, ['en'])
  assert.match(ts, /export interface ContactSubmission \{[\s\S]*?  name: string[\s\S]*?  phone\?: string[\s\S]*?  topic: "sales" \| "support"[\s\S]*?  guests\?: number[\s\S]*?  consent: boolean\n\}/)
  assert.ok(!/internalNote/.test(ts.slice(ts.indexOf('export interface ContactSubmission'), ts.indexOf('export interface ContactSubmission') + 800)), 'readOnly fields are not inputs')
  assert.match(ts, /declare module "separe" \{\n  interface SepareForms extends FormSubmissions \{\}\n\}/)
  assert.match(ts, /"contact": ContactSubmission/)
})

test('desk: no default Submissions group; form types stay out of the generated desk', () => {
  const s = defaultStructure(app.schemas.get(pid), app.project(pid))
  const flat = JSON.stringify(s)
  assert.ok(!/"id":"submissions"/.test(flat), flat)
  assert.ok(!/"type":"contact"/.test(flat) && !/"type":"businessLead"/.test(flat), 'leads are read in Submissions')
})
