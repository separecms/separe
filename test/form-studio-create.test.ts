// TES-826: submissions arrive through their form. A new document of a form type from anywhere else (the Studio's New,
// an agent, the data API) is for project admins only; `form.studioCreate` shows New in the Studio for them. The public
// intake, test submissions and write-only tokens keep working, and so does editing an existing submission.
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
const { checkSchema } = await import('../src/schema/meta.ts')
const { defineForm } = await import('../sdk/forms.js')
const { studioCreateOf, studioCreatePatch } = await import('../src/schema/type-editor.ts')

const dir = mkdtempSync(join(tmpdir(), 'separe-form-create-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-fsc'
const http = createHttpApp(app)
let cookie = ''
let csrf = ''
let pid = ''
test.after(() => rmSync(dir, { recursive: true, force: true }))

async function call(method: string, path: string, opts: { body?: unknown; token?: string; anon?: boolean } = {}) {
  const headers: Record<string, string> = {}
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (!opts.anon && cookie) { headers.cookie = cookie; headers['x-csrf-token'] = csrf }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  if (opts.anon) headers['x-forwarded-for'] = '203.0.113.9'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json }
}
async function token(label: string, permissions: string[], types?: unknown): Promise<string> {
  const r = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label, permissions, ...(types ? { types } : {}) } })
  assert.equal(r.status, 201, JSON.stringify(r.json))
  return r.json.secret
}
const create = (as: string | undefined, attributes: Record<string, unknown>, publishedId?: string) =>
  call('POST', `/p/${pid}/v1/data/actions/production`, { token: as, body: { actions: [{ actionType: 'sanity.action.document.create', ...(publishedId ? { publishedId } : {}), attributes }] } })

const SCHEMA = { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'lead', type: 'document', title: 'Leads', visibility: 'private', fields: [{ name: 'email', type: 'email' }, { name: 'note', type: 'text' }], form: { enabled: true } },
  { name: 'booking', type: 'document', title: 'Bookings', visibility: 'private', fields: [{ name: 'email', type: 'email' }], form: { enabled: true, studioCreate: true } },
] }

test('setup', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-fsc', email: 'owner@fsc.test', password: 'password1234', projectName: 'Forms' } })
  assert.equal(s.status, 201)
  csrf = s.json.csrfToken
  pid = s.json.project.id
  const r = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: SCHEMA } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
})

test('meta-validation: form.studioCreate is a boolean; defineForm takes it; the builder switch writes it', () => {
  const bad = checkSchema({ types: [{ ...SCHEMA.types[1], form: { enabled: true, studioCreate: 'yes' } }] } as never)
  assert.ok(bad.some((i) => i.path === 'types[0].form.studioCreate'), JSON.stringify(bad))
  assert.deepEqual(checkSchema(SCHEMA as never).filter((i) => /studioCreate/.test(i.path)), [])
  const f = defineForm({ name: 'callback', fields: [{ name: 'phone', type: 'phone' }], studioCreate: true })
  assert.equal(f.form.studioCreate, true)
  const t = { name: 'lead', type: 'document', form: { enabled: true, honeypot: 'website' } }
  const on = studioCreatePatch(t, true)
  assert.deepEqual(on, { form: { enabled: true, honeypot: 'website', studioCreate: true } })
  assert.equal(studioCreateOf({ ...t, ...on }), true)
  assert.deepEqual(studioCreatePatch({ ...t, ...on }, false), { form: { enabled: true, honeypot: 'website' } })
})

test('denied: an editor (and an agent with write access) cannot create a document of a form type', async () => {
  const editor = await token('editor', ['content:read', 'content:write', 'content:publish', 'content:private-fields'], { read: ['*', 'lead', 'booking'], write: null })
  for (const type of ['lead', 'booking']) {
    const r = await create(editor, { _type: type, email: 'x@fsc.test' })
    assert.equal(r.status, 403, JSON.stringify(r.json))
    assert.equal(r.json.error?.code ?? r.json.code, 'submission_create_denied', JSON.stringify(r.json))
    assert.match(JSON.stringify(r.json), /forms\/<dataset>\//) // the hint names the form endpoint
  }
  // The same through mutate (createOrReplace of a new id is a create too).
  const m = await call('POST', `/p/${pid}/v1/data/mutate/production`, { token: editor, body: { mutations: [{ createOrReplace: { _id: 'lead-x', _type: 'lead', email: 'x@fsc.test' } }] } })
  assert.equal(m.status, 403, JSON.stringify(m.json))
  // A public type stays as it was.
  assert.equal((await create(editor, { _type: 'post', title: 'Hi' })).status, 200)
  // TES-865: without content:private-fields a writer may not touch submissions at all (they are personal data).
  const noPii = await token('editor without personal data', ['content:read', 'content:write', 'content:publish'], { read: ['*', 'lead', 'booking'], write: null })
  const d = await create(noPii, { _type: 'lead', email: 'x@fsc.test' })
  assert.equal(d.status, 403, JSON.stringify(d.json))
  assert.equal(d.json.error?.code, 'form_submissions_forbidden', JSON.stringify(d.json))
  assert.match(d.json.error.hint, /content:private-fields/)
})

test('allowed: the public intake, a write-only token and project admins; editors still edit an existing submission', async () => {
  const sub = await call('POST', `/p/${pid}/v1/forms/production/lead`, { anon: true, body: { email: 'visitor@fsc.test' } })
  assert.equal(sub.status, 201, JSON.stringify(sub.json))
  const wo = await token('website form', ['content:create'], { read: ['*'], write: ['lead'] })
  const w = await call('POST', `/p/${pid}/v1/data/mutate/production`, { token: wo, body: { mutations: [{ create: { _type: 'lead', email: 'server@fsc.test' } }] } })
  assert.equal(w.status, 200, JSON.stringify(w.json))
  // The owner (a session, as in the Studio): New makes a draft with the submission's metadata; applying it publishes.
  const own = await create(undefined, { _type: 'booking', email: 'phone@fsc.test' }, 'booking-1')
  assert.equal(own.status, 200, JSON.stringify(own.json))
  const draft = app.store.load(app.dataset(app.project(pid), 'production')).get('drafts.booking-1')!
  assert.equal((draft._submission as { via: string; status: string }).via, 'api')
  const pub = await call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'booking-1' }] } })
  assert.equal(pub.status, 200, JSON.stringify(pub.json))
  const list = await call('GET', `/p/${pid}/v1/forms/production/booking/submissions`)
  assert.ok(JSON.stringify(list.json).includes('booking-1'), JSON.stringify(list.json))
  // An admin token too (imports, agents run by admins), whatever studioCreate says.
  const admin = await token('admin', ['admin'])
  assert.equal((await create(admin, { _type: 'lead', email: 'import@fsc.test' })).status, 200)
  // Editors edit a submission that exists (its draft is not a new document).
  const editor = await token('editor 2', ['content:read', 'content:write', 'content:publish', 'content:private-fields'], { read: ['*', 'lead'], write: null })
  const ed = await call('POST', `/p/${pid}/v1/data/actions/production`, { token: editor, body: { actions: [
    { actionType: 'sanity.action.document.edit', publishedId: sub.json.id, patch: { set: { note: 'Called back' } } },
    { actionType: 'sanity.action.document.publish', publishedId: sub.json.id },
  ] } })
  assert.equal(ed.status, 200, JSON.stringify(ed.json))
})

test('update_form turns studioCreate on and off (a schema change)', async () => {
  const live = await call('PUT', `/v1/projects/${pid}/schema/owner`, { body: { owner: 'live' } }) // deployed from code above; edited live from here
  assert.equal(live.status, 200, JSON.stringify(live.json))
  const on = await call('PATCH', `/v1/projects/${pid}/forms/lead`, { body: { studioCreate: true } })
  assert.equal(on.status, 200, JSON.stringify(on.json))
  assert.equal(app.schemas.get(pid).get('lead')?.form?.studioCreate, true)
  const off = await call('PATCH', `/v1/projects/${pid}/forms/lead`, { body: { studioCreate: false } })
  assert.equal(off.status, 200, JSON.stringify(off.json))
  assert.equal(app.schemas.get(pid).get('lead')?.form?.studioCreate, undefined)
  const bad = await call('PATCH', `/v1/projects/${pid}/forms/lead`, { body: { studioCreate: 'yes' } })
  assert.equal(bad.status, 400, JSON.stringify(bad.json))
  assert.equal(bad.json.error.code, 'bad_request')
})
