// TES-566: a form field that names a published document (the listing of a viewing request). create_form, update_form
// and defineForm take a `reference` field (`to`: one type or several, `multiple` for a list); on submit each id must
// name a published document of a `to` type that anonymous visitors can read, in the form's dataset, and "missing",
// "draft" and "private" answer the same. The stored value is a weak reference (an array of them with `multiple`), so
// submissions never block deleting or unpublishing content. Hand-written form types get the same check.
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
const { addForms, updateForm, formFieldSpecs } = await import('../src/forms/create.ts')
const { checkSchema } = await import('../src/schema/meta.ts')
const { submissionsCsv } = await import('../src/forms/export.ts')
const { generateTypes } = await import('../src/schema/typegen.ts')
const { fieldsFromHtml } = await import('../src/forms/html.ts')
const { runActions } = await import('../src/releases/actions.ts')
const { setFormNotifier, logNotifier } = await import('../src/forms/notify.ts')
const { automations } = await import('../src/automations/service.ts')
const sdk = await import('../sdk/forms.js')
await import('./all-modules.ts')

const dir = mkdtempSync(join(tmpdir(), 'separe-form-refs-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
const http = createHttpApp(app)
const svc = automations(app)
const notified: { fields: { label: string; value: string }[] }[] = []
setFormNotifier({ notify: async (n) => { notified.push({ fields: n.fields }) } })
test.after(() => { try { svc.engine.stop() } catch { /* closed */ } rmSync(dir, { recursive: true, force: true }); setFormNotifier(logNotifier) })

const owner = app.admin.createUser({ email: 'owner@refs.test', name: 'Owner', status: 'active' })
const project = app.admin.createProject({ name: 'Refs', ownerId: owner.id })
const pid = project.id
const ds = app.dataset(project)
const staging = app.admin.createDataset(pid, 'staging', 'public')
const vault = app.admin.createDataset(pid, 'vault', 'private')
const ownerA = () => app.identity.userAccess(pid, owner)!
const ctxOf = (d = ds) => ({ project: app.project(pid), ds: d, access: ownerA() })
const store = (d = ds) => app.store.load(d)
let ip = 1
async function post(type: string, body: Record<string, unknown> | URLSearchParams, opts: { dataset?: string; token?: string } = {}) {
  const form = body instanceof URLSearchParams
  const headers: Record<string, string> = { 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json', 'x-forwarded-for': `10.7.0.${ip++}` }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  const res = await http.request(`http://cms.test/p/${pid}/v1/forms/${opts.dataset ?? 'production'}/${type}`, { method: 'POST', headers, body: form ? body.toString() : JSON.stringify(body) })
  return { status: res.status, json: await res.json() as any }
}
const token = (permissions: string[], types?: { read: string[] | null; write: string[] | null }) => app.admin.createToken({ projectId: pid, label: `t-${permissions.join('+')}`, permissions: permissions as never, types }).secret
async function get(path: string, tok: string) {
  const res = await http.request(`http://cms.test${path}`, { headers: { authorization: `Bearer ${tok}` } })
  return { status: res.status, json: await res.json() as any }
}

const VIEWING = {
  title: 'Viewing requests', typeName: 'viewingRequest', notify: ['office@refs.test'],
  fields: [
    { name: 'listing', type: 'reference', to: 'listing', required: true },
    { name: 'related', type: 'reference', to: ['post', 'event'], multiple: true, max: 3 },
    { name: 'name', type: 'string', title: 'Name', required: true },
    { name: 'email', type: 'email', title: 'Email', required: true },
  ],
}
const person = { name: 'Eva', email: 'eva@x.test' }

test('setup: public listings, posts and events, a private type, a hand-written form; the schema is edited live', () => {
  app.schemas.setOwner(pid, 'live')
  app.schemas.save(pid, { types: [
    { name: 'agent', type: 'document', fields: [{ name: 'name', type: 'string' }, { name: 'email', type: 'string' }] },
    { name: 'listing', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'agent', type: 'reference', to: [{ type: 'agent' }] }] },
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] },
    { name: 'event', type: 'document', fields: [{ name: 'title', type: 'string' }] },
    { name: 'page', type: 'document', perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }] },
    { name: 'note', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }] },
    // Hand-written: a strong reference and an array of references to two types; the same check applies.
    { name: 'enquiry', type: 'document', visibility: 'private', form: { enabled: true }, fields: [
      { name: 'listing', type: 'reference', to: [{ type: 'listing' }], validation: { required: true } },
      { name: 'related', type: 'array', of: [{ type: 'reference', to: [{ type: 'post' }, { type: 'event' }] }], validation: { max: 2 } },
      { name: 'email', type: 'email' }] },
  ] } as never, { author: owner.id, via: 'live' })
  const create = (id: string, type: string, attributes: Record<string, unknown>, publish = true, d = ds) => runActions(app, ctxOf(d), [
    { actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, ...attributes } },
    ...(publish ? [{ actionType: 'sanity.action.document.publish', publishedId: id }] : []),
  ] as never)
  create('agent-jana', 'agent', { name: 'Jana', email: 'jana@refs.test' })
  create('flat-1', 'listing', { title: 'Flat in Ruzinov', agent: { _type: 'reference', _ref: 'agent-jana' } })
  create('flat-2', 'listing', { title: 'House in Devin' })
  create('flat-draft', 'listing', { title: 'Not yet' }, false)
  create('post-1', 'post', { title: 'Moving checklist' })
  create('post-2', 'post', { title: 'Mortgage basics' })
  create('event-1', 'event', { title: 'Open house' })
  create('page-private', 'page', { title: 'Internal page', _visibility: 'private' })
  create('note-1', 'note', { title: 'Secret' })
  create('flat-staging', 'listing', { title: 'Staging only' }, true, staging)
  create('flat-vault', 'listing', { title: 'Vault listing' }, true, vault)
  for (const id of ['flat-1', 'post-1', 'note-1']) assert.ok(store().get(id), id)
})

test('definition: create_form takes reference fields; "to" must name public document types (not private, not a form, not missing)', async () => {
  const bad = (to: unknown) => addForms(app, pid, [{ title: 'Bad', typeName: 'bad', fields: [{ name: 'x', type: 'reference', to } as never, { name: 'email', type: 'email' }] }], { userId: owner.id, dryRun: true })
  for (const [to, msg] of [['note', /private type/], ['nope', /No document type "nope"/], ['enquiry', /is a form/], [['post', 'note'], /private type/]] as const) {
    await assert.rejects(() => bad(to), (e: any) => e.code === 'invalid_form_fields' && e.status === 400 && e.details.some((d: any) => d.path === 'fields[0].to' && msg.test(d.message)) && /reference/.test(e.hint), String(to))
  }
  await assert.rejects(() => bad(undefined), (e: any) => e.code === 'invalid_form_fields' && e.details.some((d: any) => d.path === 'fields[0].to'), 'to is required')
  await assert.rejects(() => addForms(app, pid, [{ title: 'Bad', typeName: 'bad', fields: [{ name: 'x', type: 'reference', to: 'post', multiple: true, max: 21 }] }], { userId: owner.id }),
    (e: any) => e.code === 'invalid_form_fields' && e.details.some((d: any) => d.path === 'fields[0].max'), 'at most 20')
  assert.equal((await bad('page')).saved, false, 'a type with per-document visibility has public documents: allowed')

  const r = await addForms(app, pid, [VIEWING as never], { userId: owner.id })
  assert.equal(r.saved, true)
  const t = app.schemas.get(pid).get('viewingRequest')!
  assert.deepEqual(t.fields.find((f) => f.name === 'listing'), { name: 'listing', type: 'reference', title: 'Listing', to: [{ type: 'listing' }], weak: true, validation: { required: true } })
  assert.deepEqual(t.fields.find((f) => f.name === 'related'), { name: 'related', type: 'array', title: 'Related', of: [{ type: 'reference', to: [{ type: 'post' }, { type: 'event' }], weak: true }], validation: { max: 3 } })
  // The field list round-trips (get_form, the Studio's form builder).
  assert.deepEqual(formFieldSpecs(t).slice(0, 2), [
    { name: 'listing', type: 'reference', title: 'Listing', to: 'listing', required: true },
    { name: 'related', type: 'reference', title: 'Related', to: ['post', 'event'], multiple: true, max: 3 },
  ])
  // The embed code fills the id in a hidden input (repeated for a list); no list of documents anywhere.
  const html = r.endpoints[0].snippets!.html
  assert.match(html, /<input type="hidden" name="listing" value="LISTING_ID">/)
  assert.equal(html.match(/name="related"/g)?.length, 2)
  assert.match(r.endpoints[0].snippets!.fetch, /listing: 'LISTING_ID'/)
  assert.ok(!/flat-1|Flat in/.test(JSON.stringify(r)), 'the form definition never lists documents')
})

test('definition: update_form and a hand-written or defineForm type follow the same rule', () => {
  const current = formFieldSpecs(app.schemas.get(pid).get('viewingRequest')!)
  assert.throws(() => updateForm(app, pid, 'viewingRequest', { fields: [...current, { name: 'secret', type: 'reference', to: 'note' }] }, { userId: owner.id, dryRun: true }),
    (e: any) => e.code === 'invalid_form_fields' && e.details[0].path === `fields[${current.length}].to`)
  const ok = updateForm(app, pid, 'viewingRequest', { fields: current.map((f) => (f.name === 'related' ? { name: 'related', type: 'reference', to: ['post', 'event'], multiple: true, max: 3 } : f)) }, { userId: owner.id, dryRun: true })
  assert.equal(ok.dryRun, true)
  const schema = app.schemas.get(pid).def
  const handWritten = { name: 'leak', type: 'document', visibility: 'private', form: { enabled: true }, fields: [{ name: 'note', type: 'reference', to: [{ type: 'note' }] }, { name: 'internal', type: 'reference', readOnly: true, to: [{ type: 'note' }] }] }
  const issues = checkSchema({ types: [...schema.types, handWritten] } as never)
  assert.equal(issues.filter((i) => /form's reference fields/.test(i.message)).length, 1, JSON.stringify(issues))
  const defined = sdk.defineForm({ name: 'viaCode', fields: [{ name: 'note', type: 'reference', to: 'note' }] })
  assert.ok(checkSchema({ types: [...schema.types, defined] } as never).some((i) => /private type/.test(i.message)))
  assert.deepEqual(checkSchema({ types: [...schema.types, sdk.defineForm({ name: 'viaCode', fields: [{ name: 'listing', type: 'reference', to: [{ type: 'listing' }] }] })] } as never), [])
})

test('submit: an id, { _ref }, a list (JSON array or repeated inputs); stored as weak references with keys', async () => {
  notified.length = 0
  const one = await post('viewingRequest', { listing: 'flat-1', related: ['post-1', { _ref: 'event-1' }], ...person })
  assert.equal(one.status, 201, JSON.stringify(one.json))
  const d = store().get(one.json.id)!
  assert.deepEqual(d.listing, { _type: 'reference', _ref: 'flat-1', _weak: true })
  const related = d.related as any[]
  assert.deepEqual(related.map((x) => [x._type, x._ref, x._weak, typeof x._key]), [['reference', 'post-1', true, 'string'], ['reference', 'event-1', true, 'string']])
  const two = await post('viewingRequest', new URLSearchParams([['listing', 'flat-2'], ['related', 'post-2'], ['related', 'post-1'], ['name', 'Ivo'], ['email', 'ivo@x.test']]))
  assert.equal(two.status, 201, JSON.stringify(two.json))
  assert.deepEqual((store().get(two.json.id)!.related as any[]).map((x) => x._ref), ['post-2', 'post-1'])
  const three = await post('viewingRequest', new URLSearchParams([['listing', 'flat-1'], ['related', 'post-2'], ['name', 'Ola'], ['email', 'ola@x.test']]))
  assert.deepEqual((store().get(three.json.id)!.related as any[]).map((x) => x._ref), ['post-2'], 'one input is a list of one')
  assert.equal((await post('viewingRequest', { listing: { _ref: 'flat-2' }, ...person })).status, 201)
  await new Promise((r) => setTimeout(r, 10))
  // The notification email shows the document's title next to its id.
  assert.ok(notified.some((n) => n.fields.some((f) => f.label === 'Listing' && f.value === 'Flat in Ruzinov (flat-1)')), JSON.stringify(notified[0]))
})

test('submit: unknown, draft, private and other-dataset ids are refused alike; wrong type, too many and duplicates too', async () => {
  const refusal = async (body: Record<string, unknown>) => {
    const r = await post('viewingRequest', { ...person, ...body })
    assert.equal(r.status, 422, JSON.stringify(r.json))
    assert.equal(r.json.error.code, 'validation_failed')
    return r.json.error.details as any[]
  }
  // Never confirm that a draft or a private document exists: the same code, path and message as an unknown id.
  const missing = await refusal({ listing: 'nope' })
  for (const id of ['flat-draft', 'drafts.flat-draft', 'note-1', 'page-private', 'flat-staging', 'flat-vault', 'viewingRequest']) {
    assert.deepEqual(await refusal({ listing: id }), missing, id)
  }
  assert.equal(missing[0].code, 'reference_missing')
  assert.equal(missing[0].path, 'listing')
  assert.ok(!JSON.stringify(missing).includes('nope'), 'the submitted id is not reflected')
  assert.deepEqual((await refusal({ listing: 'flat-1', related: ['post-1', 'note-1'] })).map((x) => [x.code, x.path]), [['reference_missing', 'related[1]']])
  assert.deepEqual((await refusal({ listing: 'post-1' })).map((x) => x.code), ['reference_type'], 'a public document of another type')
  assert.deepEqual((await refusal({ listing: 'flat-1', related: ['flat-2'] })).map((x) => x.code), ['reference_type'])
  assert.deepEqual((await refusal({ listing: 'flat-1', related: ['post-1', 'post-2', 'event-1', 'post-1'] })).map((x) => x.code).sort(), ['duplicate_reference', 'max'])
  assert.deepEqual((await refusal({ listing: 'flat-1', related: ['post-1', 'post-1'] })).map((x) => x.code), ['duplicate_reference'])
  assert.deepEqual((await refusal({ related: ['post-1'] })).map((x) => x.code), ['required'])
  // The browser check (validateForm) has the same shape rules.
  const def = app.schemas.get(pid).get('viewingRequest')!
  assert.deepEqual(sdk.validateForm(def as never, { ...person, listing: 'flat-1', related: ['post-1', 'post-1'] }).errors.map((e) => e.code), ['duplicate_reference'])
  assert.equal(sdk.validateForm(def as never, { ...person, listing: 'flat-1', related: ['a', 'b', 'c', 'd'] }).errors[0].code, 'max')
})

test('the form\'s dataset: a listing of another dataset is refused; a private dataset accepts only server-side (token) submissions', async () => {
  assert.equal((await post('viewingRequest', { listing: 'flat-staging', ...person }, { dataset: 'staging' })).status, 201)
  assert.equal((await post('viewingRequest', { listing: 'flat-1', ...person }, { dataset: 'staging' })).status, 422)
  const anon = await post('viewingRequest', { listing: 'flat-vault', ...person }, { dataset: 'vault' })
  assert.equal(anon.status, 422, 'anonymous visitors read nothing in a private dataset')
  const writer = token(['content:create'], { read: [], write: ['viewingRequest'] })
  assert.equal((await post('viewingRequest', { listing: 'flat-vault', ...person }, { dataset: 'vault', token: writer })).status, 201)
  assert.equal((await post('viewingRequest', { listing: 'note-1', ...person }, { token: writer })).status, 422, 'a token never reaches private documents either')
})

test('hand-written form types: the same check for arrays of references to several types', async () => {
  assert.equal((await post('enquiry', { listing: 'flat-1', related: ['post-1', 'event-1'], email: 'a@x.test' })).status, 201)
  for (const body of [{ listing: 'flat-draft' }, { listing: 'flat-1', related: ['note-1'] }, { listing: 'flat-1', related: ['post-1', 'post-1'] }, { listing: 'flat-1', related: ['post-1', 'post-2', 'event-1'] }]) {
    const r = await post('enquiry', { ...body, email: 'a@x.test' })
    assert.equal(r.status, 422, JSON.stringify(body))
  }
})

test('integrity: deleting or unpublishing a referenced document is never blocked by submissions; the reference stays', async () => {
  const s = await post('viewingRequest', { listing: 'flat-2', related: ['post-2'], ...person })
  assert.equal(s.status, 201)
  runActions(app, ctxOf(), [{ actionType: 'sanity.action.document.unpublish', publishedId: 'post-2' }] as never)
  assert.ok(!store().get('post-2'), 'unpublished')
  runActions(app, ctxOf(), [{ actionType: 'sanity.action.document.delete', publishedId: 'flat-2' }] as never)
  assert.ok(!store().get('flat-2'), 'deleted')
  const d = store().get(s.json.id)!
  assert.equal((d.listing as any)._ref, 'flat-2', 'the submission keeps the id')
  // A new submission for the deleted listing is refused.
  assert.equal((await post('viewingRequest', { listing: 'flat-2', ...person })).status, 422)
})

test('exports, typegen, test submissions and pasted HTML handle references', async () => {
  const t = app.schemas.get(pid).get('viewingRequest')!
  const docs = [...store().values()].filter((d) => d._type === 'viewingRequest' && !String(d._id).startsWith('drafts.'))
  const csv = submissionsCsv(t, docs)
  assert.match(csv, /,flat-1,"post-1; event-1",Eva,/)
  const ts = generateTypes(app.schemas.get(pid).def as never, ['en'])
  assert.match(ts, /export interface ViewingRequestSubmission \{[\s\S]*?listing: string \| \{ _ref: string \}[\s\S]*?related\?: Array<string \| \{ _ref: string \}>/)
  assert.match(ts, /export interface ViewingRequest extends DocumentBase \{[^}]*listing: Reference<"listing">\n  related\?: Array<\(Reference<"post" \| "event"> & \{ _type: "reference"; _key: string \}\)>/)
  const writer = token(['content:read', 'content:private-fields', 'content:write', 'content:publish'], { read: ['*', 'viewingRequest'], write: ['viewingRequest'] }) // TES-865
  const sent = await http.request(`http://cms.test/p/${pid}/v1/forms/production/viewingRequest/test`, { method: 'POST', headers: { authorization: `Bearer ${writer}`, 'content-type': 'application/json' }, body: '{}' })
  const body = await sent.json() as any
  assert.equal(sent.status, 201, JSON.stringify(body))
  assert.equal(typeof body.sent.listing, 'string', 'a published listing was picked')
  const form = await get(`/v1/projects/${pid}/forms/viewingRequest`, writer)
  assert.equal(form.status, 200)
  assert.deepEqual(form.json.fields[0], { name: 'listing', type: 'reference', title: 'Listing', to: 'listing', required: true })
  const parsed = fieldsFromHtml('<form><input type="hidden" name="listing" value="x"><input name="email" type="email"></form>')
  assert.ok(parsed.notes.some((n) => n.includes('"listing"') && n.includes('reference')))
})

test('automations: form.submitted carries the reference; GROQ follows it (listing->agent)', async () => {
  const actx = { access: ownerA(), project: app.project(pid) }
  svc.save(actx, { id: 'route', title: 'Route', trigger: { type: 'form.submitted', form: 'viewingRequest' }, steps: [
    { id: 'agent', type: 'query', with: { query: '*[_id == $id][0]{ name, email }', params: { id: { expr: '$trigger.submission.listing->agent._ref' } } } },
    { id: 'direct', type: 'set', with: { email: { expr: '$trigger.submission.listing->agent->email' } } },
  ] } as never)
  svc.enable(actx, 'route')
  await post('viewingRequest', { listing: 'flat-1', ...person })
  await svc.engine.drain()
  const run = svc.getRun(actx, svc.runs(actx, { automationId: 'route' }).runs[0].id)
  assert.equal(run.status, 'succeeded', JSON.stringify(run.error))
  const out = (id: string) => (run.steps as any[]).find((x) => x.id === id || x.stepId === id)?.output
  assert.deepEqual(out('agent').result, { name: 'Jana', email: 'jana@refs.test' })
  assert.deepEqual(out('direct'), { email: 'jana@refs.test' })
  svc.disable(actx, 'route')
})
