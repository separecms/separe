// WS-I: private types & forms. Part 1 tries to exfiltrate private data through every public path; part 2 drives
// the form endpoint (captcha, honeypot, limits, origins, files, idempotency, webhooks, retention, redirects).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHmac } from 'node:crypto'
import sharp from 'sharp'

process.env.SEPARE_SECRET_KEY = 'test-secret-key-0123456789abcdef-0123456789'
process.env.SEPARE_TRUSTED_PROXIES = 'loopback'

const { loadConfig } = await import('../src/config.ts')
const { App } = await import('../src/server/context.ts')
const { createHttpApp } = await import('../src/server/http.ts')
const { setFormNotifier, logNotifier } = await import('../src/forms/notify.ts')
const { runRetention } = await import('../src/forms/retention.ts')
const { signPrivateUrl, privateFileOfAssetId } = await import('../src/forms/signed.ts')
const { signedAssetUrl } = await import('../src/media/private.ts')
const { hashIp } = await import('../src/forms/secret.ts')
const { checkSchema } = await import('../src/schema/meta.ts')

const dir = mkdtempSync(join(tmpdir(), 'separe-forms-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-forms'
const http = createHttpApp(app)
let cookie = ''
let csrf = ''
let ipN = 1
const nextIp = () => { ipN++; return `10.1.${ipN >> 8}.${ipN & 255}` }

interface CallOpts { body?: unknown; token?: string; raw?: BodyInit; headers?: Record<string, string>; anon?: boolean }
async function call(method: string, path: string, opts: CallOpts = {}) {
  const headers: Record<string, string> = { ...opts.headers }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (!opts.anon && cookie) { headers.cookie = cookie; headers['x-csrf-token'] = csrf }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.raw ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined), redirect: 'manual' })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json, text, headers: res.headers }
}
/** Anonymous form POST from a fresh client IP (so rate limits only bite where a test wants them to). */
const submit = (type: string, body: Record<string, unknown>, opts: CallOpts & { ip?: string } = {}) =>
  call('POST', `/p/${pid}/v1/forms/production/${type}`, { anon: true, ...opts, body, headers: { 'x-forwarded-for': opts.ip ?? nextIp(), ...opts.headers } })
const query = (q: string, params: Record<string, unknown> = {}, opts: CallOpts = { anon: true }) => {
  const qs = new URLSearchParams({ query: q })
  for (const [k, v] of Object.entries(params)) qs.set(`$${k}`, JSON.stringify(v))
  return call('GET', `/p/${pid}/v1/data/query/production?${qs}`, opts)
}

test.after(() => { rmSync(dir, { recursive: true, force: true }); setFormNotifier(logNotifier) })

let pid = ''
let leadId = ''
let noteId = ''
let privateAssetId = ''
let privateFile = ''
let pdf: Uint8Array<ArrayBuffer>
let png: Uint8Array<ArrayBuffer>
const contact = (extra: Record<string, unknown> = {}) => ({ _page: '/kontakt', _formTitle: 'Napíšte nám', name: 'Alice Secret', email: 'alice@secret.test', message: 'Call me', agree: 'on', ...extra })

const SCHEMA = { types: [
  { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }] },
  { name: 'post', type: 'document', fields: [
    { name: 'title', type: 'string' },
    { name: 'author', type: 'reference', to: [{ type: 'author' }] },
    { name: 'lead', type: 'reference', to: [{ type: 'lead' }], allowPrivateRef: true },
    { name: 'leadWeak', type: 'reference', to: [{ type: 'lead' }], weak: true },
    { name: 'note', type: 'reference', to: [{ type: 'secretNote' }], weak: true },
    { name: 'cover', type: 'image' },
  ] },
  { name: 'secretNote', type: 'document', visibility: 'private', fields: [{ name: 'text', type: 'string' }, { name: 'author', type: 'reference', to: [{ type: 'author' }] }] },
  { name: 'lead', type: 'document', title: 'Leads', visibility: 'private', fields: [
    { name: 'name', type: 'string', validation: { required: true } },
    { name: 'email', type: 'email', validation: { required: true } },
    { name: 'message', type: 'text' },
    { name: 'attachment', type: 'file' },
    { name: 'photos', type: 'array', of: [{ type: 'image' }] },
    // TES-566: a field the form accepts points to public types only (a private target could never be submitted). A
    // private note id still answers like a missing one (reference_missing, never reference_type) on every write path.
    { name: 'relatedPost', type: 'reference', to: [{ type: 'post' }] },
    { name: 'agree', type: 'boolean', title: 'I agree', options: { consent: true, consentText: 'I agree to be contacted about my request.' } },
    { name: 'internalNote', type: 'text', readOnly: true },
  ], form: { enabled: true, honeypot: 'website', maxFileMb: 0.5, accept: 'image/*,application/pdf', maxFiles: 3 } },
  { name: 'captchaLead', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'email' }], form: { enabled: true } },
  { name: 'recaptchaLead', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'email' }], form: { enabled: true } },
  { name: 'serverLead', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'email' }], form: { enabled: true, requireToken: true } },
  { name: 'htmlLead', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'email', validation: { required: true } }], form: { enabled: true } },
  { name: 'plainLead', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'email' }], form: { enabled: true } },
] }

const SETTINGS: Record<string, Record<string, unknown>> = {
  lead: {
    statuses: [{ value: 'new', title: { en: 'New', sk: 'Nový' } }, { value: 'in_progress', title: 'Rieši sa' }, { value: 'resolved', title: 'Vybavený' }, { value: 'spam', title: 'Spam' }],
    rateLimit: { perMinute: 3, perHour: 20 }, origins: ['https://site.test'], retentionDays: 30, notify: ['sales@site.test'],
  },
  captchaLead: { captcha: { provider: 'turnstile', secretEnv: 'TEST_TURNSTILE_SECRET' } },
  recaptchaLead: { captcha: { provider: 'recaptcha', secretEnv: 'TEST_RECAPTCHA_SECRET', minScore: 0.7 } },
  htmlLead: { successRedirect: 'https://site.test/thanks', errorRedirect: 'https://site.test/oops' },
}

test('setup: project, schema with private types, public content, private content', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-forms', email: 'owner@forms.test', password: 'password1234', projectName: 'Forms' } })
  assert.equal(s.status, 201)
  csrf = s.json.csrfToken
  pid = s.json.project.id
  const r = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: SCHEMA } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  // 0.17: operational form settings are project settings (PATCH …/forms/:type), not schema.
  for (const [type, body] of Object.entries(SETTINGS)) {
    const p = await call('PATCH', `/v1/projects/${pid}/forms/${type}`, { body })
    assert.equal(p.status, 200, JSON.stringify(p.json))
  }
  pdf = new TextEncoder().encode('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n') as Uint8Array<ArrayBuffer>
  png = new Uint8Array(await sharp({ create: { width: 4, height: 4, channels: 3, background: '#c00' } }).png().toBuffer()) as Uint8Array<ArrayBuffer>

  // A real submission with a private file (multipart), then public content that points at it.
  const fd = new FormData()
  for (const [k, v] of Object.entries(contact())) fd.set(k, String(v))
  fd.set('attachment', new File([pdf], 'cv.pdf', { type: 'application/pdf' }))
  const sub = await call('POST', `/p/${pid}/v1/forms/production/lead`, { anon: true, raw: fd, headers: { 'x-forwarded-for': '203.0.113.7' } })
  assert.equal(sub.status, 201, JSON.stringify(sub.json))
  leadId = sub.json.id
  const lead = app.store.load(app.dataset(app.project(pid), 'production')).get(leadId)!
  privateAssetId = (lead.attachment as any).asset._ref
  assert.match(privateAssetId, /^private-file-[a-f0-9]{40}-pdf$/)
  privateFile = privateAssetId.replace(/^private-file-/, '').replace(/-pdf$/, '.pdf')

  const w = await call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: [
    { actionType: 'sanity.action.document.create', publishedId: 'author-1', attributes: { _type: 'author', name: 'Ann' } },
    { actionType: 'sanity.action.document.publish', publishedId: 'author-1' },
    { actionType: 'sanity.action.document.create', publishedId: 'note-1', attributes: { _type: 'secretNote', text: 'top secret', author: 'author-1' } },
    { actionType: 'sanity.action.document.publish', publishedId: 'note-1' },
    { actionType: 'sanity.action.document.create', publishedId: 'post-1', attributes: { _type: 'post', title: 'Hello', author: 'author-1', lead: leadId, leadWeak: leadId, note: 'note-1' } },
    { actionType: 'sanity.action.document.publish', publishedId: 'post-1' },
  ] } })
  assert.equal(w.status, 200, JSON.stringify(w.json))
  noteId = 'note-1'
})

// =====================================================================================================================
// Part 1: leak tests. Anonymous readers on a PUBLIC dataset, published perspective.
// =====================================================================================================================

test('leak: *[_type == private] and byId hints return nothing', async () => {
  assert.deepEqual((await query('*[_type == "lead"]')).json.result, [])
  assert.deepEqual((await query('*[_type in ["lead", "secretNote"]]')).json.result, [])
  assert.deepEqual((await query('*[_id == $id]', { id: leadId })).json.result, [])
  assert.equal((await query('*[_id == $id][0]', { id: noteId })).json.result, null)
  assert.deepEqual((await query('*[_id in [$a, $b]]', { a: leadId, b: noteId })).json.result, [])
  assert.deepEqual((await query('*[string::startsWith(_id, "note")]')).json.result, [])
  // Positive control: an owner sees them.
  assert.equal((await query('*[_type == "lead"]', {}, {})).json.result.length, 1)
})

test('leak: count(*) and boolean oracles do not reveal private documents', async () => {
  const pub = (await query('count(*)')).json.result
  assert.equal(pub, 2, 'only author-1 and post-1 are public')
  assert.equal((await query('count(*[_type == "lead"])')).json.result, 0)
  assert.equal((await query('count(*[_type == "lead" && email == "alice@secret.test"]) > 0')).json.result, false)
  assert.equal((await query('select(count(*[name match "Alice"]) > 0 => "yes", "no")')).json.result, 'no')
  assert.deepEqual((await query('*[_type == "post" && count(*[_type == "lead" && name match "Alice*"]) > 0]{_id}')).json.result, [])
  assert.deepEqual((await query('array::unique(*._type)')).json.result.sort(), ['author', 'post'])
  assert.deepEqual((await query('*[defined(_submission)]')).json.result, [])
  assert.deepEqual((await query('*[defined(email) || defined(text)]')).json.result, [])
})

test('leak: -> dereferences of private documents resolve to null (strong allowPrivateRef and weak)', async () => {
  const r = (await query('*[_id == "post-1"][0]{title, lead->, "name": lead->name, "weak": leadWeak->email, "note": note->text, "a": author->name}')).json.result
  assert.deepEqual(r, { title: 'Hello', lead: null, name: null, weak: null, note: null, a: 'Ann' })
  // Owner sees through.
  const o = (await query('*[_id == "post-1"][0]{"name": lead->name}', {}, {})).json.result
  assert.equal(o.name, 'Alice Secret')
})

test('leak: references() and reverse lookups ignore private referrers', async () => {
  // secretNote note-1 references author-1; lead references nothing public yet.
  const r = (await query('*[_id == "author-1"][0]{"refs": *[references(^._id)]._id, "n": count(*[references("author-1")])}')).json.result
  assert.deepEqual(r, { refs: ['post-1'], n: 1 })
  assert.deepEqual((await query('*[references($id)]._id', { id: noteId })).json.result, ['post-1'], 'the public post itself stays visible')
  assert.deepEqual((await query('*[_type == "secretNote" && references("author-1")]')).json.result, [])
})

test('leak: private assets are invisible as documents and through image/file fields', async () => {
  assert.deepEqual((await query('*[_type == "separe.fileAsset"]')).json.result, [])
  assert.deepEqual((await query('*[private == true]')).json.result, [])
  assert.deepEqual((await query('*[_id == $id]', { id: privateAssetId })).json.result, [])
})

test('leak: /data/doc (SDK getDocuments) and cacheTags never include private ids', async () => {
  const r = await call('GET', `/p/${pid}/v1/data/doc/production/${leadId},${noteId},${privateAssetId},post-1`, { anon: true })
  assert.equal(r.status, 200)
  assert.deepEqual(r.json.documents.map((d: any) => d._id), ['post-1'])
  const q = await query('*[_type in ["post", "lead", "secretNote"]]{_id}')
  assert.ok(!q.json.cacheTags.some((t: string) => t.includes(leadId) || t.includes(noteId)))
  assert.ok(!JSON.stringify(q.json).includes(leadId))
})

test('leak: drafts/raw perspectives stay closed to anonymous readers', async () => {
  for (const p of ['drafts', 'raw']) assert.equal((await call('GET', `/p/${pid}/v1/data/query/production?query=*&perspective=${p}`, { anon: true })).status, 401)
})

test('leak: ETag does not change when a form is submitted (no side channel, no cache churn)', async () => {
  // WS-M: ETags hash the result, so the query must include what the public change below alters (the author name).
  const q = `/p/${pid}/v1/data/query/production?query=${encodeURIComponent('*[_type=="post"]{title, "author": author->name}')}`
  const first = await call('GET', q, { anon: true })
  const etag = first.headers.get('etag')!
  assert.ok(etag)
  assert.equal((await submit('lead', contact({ email: 'bob@secret.test' }))).status, 201)
  assert.equal((await call('GET', q, { anon: true, headers: { 'if-none-match': etag } })).status, 304)
  // A public change to the result does bump it.
  await call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'author-1', patch: { set: { name: 'Ann B' } } }, { actionType: 'sanity.action.document.publish', publishedId: 'author-1' }] } })
  assert.equal((await call('GET', q, { anon: true, headers: { 'if-none-match': etag } })).status, 200)
})

test('leak: exposeSchema llms.txt / schema.json hide private types and their fields', async () => {
  await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { exposeSchema: true } } })
  const txt = await call('GET', `/p/${pid}/v1/llms.txt`, { anon: true })
  assert.equal(txt.status, 200)
  for (const secret of ['secretNote', 'internalNote', '"Leads"', 'ref→lead', 'captchaLead', 'serverLead', 'consent']) assert.ok(!txt.text.includes(secret), `llms.txt leaks "${secret}"`)
  const js = await call('GET', `/p/${pid}/v1/schema.json`, { anon: true })
  const names = js.json.types.map((t: any) => t.name)
  assert.deepEqual(names.sort(), ['author', 'post'])
  const post = js.json.types.find((t: any) => t.name === 'post')
  assert.deepEqual(post.fields.find((f: any) => f.name === 'lead').to, [], 'reference targets do not name private types')
  assert.ok(!JSON.stringify(js.json).includes('secretNote') && !JSON.stringify(js.json).includes('internalNote'))
  // Only the public input contract of anonymous forms is listed (never requireToken forms, never readOnly fields).
  const lead = js.json.forms.find((f: any) => f.type === 'lead')
  assert.ok(lead.fields.some((f: any) => f.name === 'email') && !lead.fields.some((f: any) => f.name === 'internalNote'))
  assert.ok(!js.json.forms.some((f: any) => f.type === 'serverLead'))
  // Owners still get everything (marked private).
  const full = await call('GET', `/p/${pid}/v1/llms.txt`)
  assert.match(full.text, /lead "Leads" \(private: never public\) \(form; _submission\.status ∈ new\|in_progress\|resolved\|spam\)/)
  await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { exposeSchema: false } } })
})

test('leak: the public CDN never serves private blobs; signed URLs cannot be guessed or reused', async () => {
  // Public CDN routes: not found (the blob lives under private/<pid>/, which these routes never resolve).
  assert.equal((await call('GET', `/files/${pid}/production/${privateFile}`, { anon: true })).status, 404)
  assert.equal((await call('GET', `/images/${pid}/production/${privateFile}`, { anon: true })).status, 404)
  assert.equal((await call('GET', `/files/${pid}/production/../private/${pid}/${privateFile}`, { anon: true })).status, 404)
  // Private route without / with forged signatures.
  const base = `/files/private/${pid}/${privateFile}`
  assert.equal((await call('GET', base, { anon: true })).status, 403)
  const exp = Math.floor(Date.now() / 1000) + 300
  assert.equal((await call('GET', `${base}?exp=${exp}&sig=${'A'.repeat(43)}`, { anon: true })).status, 403)
  const forged = createHmac('sha256', 'guess').update(`${pid}/${privateFile}\n${exp}`).digest('base64url')
  assert.equal((await call('GET', `${base}?exp=${exp}&sig=${forged}`, { anon: true })).status, 403)
  // A valid signature for one file does not open another, and exp cannot be stretched.
  const good = new URL(signPrivateUrl(app.config, pid, privateFile).url)
  const sig = good.searchParams.get('sig')!, gexp = good.searchParams.get('exp')!
  assert.equal((await call('GET', `/files/private/${pid}/${'0'.repeat(40)}.pdf?exp=${gexp}&sig=${sig}`, { anon: true })).status, 403)
  assert.equal((await call('GET', `${base}?exp=${Number(gexp) + 3600}&sig=${sig}`, { anon: true })).status, 403)
  // Expired links answer 410.
  const old = new URL(signPrivateUrl(app.config, pid, privateFile, 300, Date.now() - 3600e3).url)
  assert.equal((await call('GET', `${base}?${old.searchParams}`, { anon: true })).status, 410)
  // The real thing: sandboxed, not cacheable, never sniffed.
  const ok = await call('GET', `${good.pathname}${good.search}`, { anon: true })
  assert.equal(ok.status, 200)
  assert.equal(ok.headers.get('cache-control'), 'private, no-store')
  assert.match(ok.headers.get('content-security-policy')!, /sandbox/)
  assert.equal(ok.headers.get('x-content-type-options'), 'nosniff')
  assert.match(ok.text, /^%PDF/)
})

test('leak: signed URLs are only issued to readers', async () => {
  const path = `/p/${pid}/v1/assets/private-url/production/${privateAssetId}`
  assert.equal((await call('GET', path, { anon: true })).status, 401)
  const r = await call('GET', path)
  assert.equal(r.status, 200)
  assert.match(r.json.url, new RegExp(`^http://cms\\.test/files/private/${pid}/[a-f0-9]{40}\\.pdf\\?exp=\\d+&sig=`))
  // Asset documents of private files carry no public URL.
  const asset = (await query('*[_id == $id][0]', { id: privateAssetId }, {})).json.result
  assert.equal(asset.private, true)
  assert.equal(asset.url, null)
})

// 0.59 review: which file a signed URL opens comes from the private asset's own id and type. A document's `path` and
// `private` fields are whatever a writer stored, so they must never choose the file.
test('leak: a document that names another private file in its fields gets no signed URL for it', async () => {
  const create = (id: string) => call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: [
    { actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'post', title: 'Sneaky', private: true, path: `private/${privateFile}`, url: null } },
    { actionType: 'sanity.action.document.publish', publishedId: id },
  ] } })
  // An ordinary id, and an id shaped like a private file's (of content the writer made up).
  const fakeId = `private-file-${'0'.repeat(40)}-pdf`
  for (const id of ['sneaky', fakeId]) {
    const made = await create(id)
    assert.equal(made.status, 200, JSON.stringify(made.json))
    const stored = app.store.load(app.dataset(app.project(pid))).get(id) as Record<string, unknown>
    assert.equal(stored.path, `private/${privateFile}`, 'the writer stored the other file\'s name')
    const r = await call('GET', `/p/${pid}/v1/assets/private-url/production/${id}`)
    assert.equal(r.status, 404, JSON.stringify(r.json))
    assert.ok(!JSON.stringify(r.json).includes(privateFile))
    // The MCP tool get_asset signs through the same function.
    assert.throws(() => signedAssetUrl(app, { project: app.project(pid), ds: app.dataset(app.project(pid)), access: app.identity.access({ kind: 'user', user: app.admin.userByEmail('owner@forms.test')! }, pid) } as never, id), /Private asset/)
  }
  const gone = await call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: ['sneaky', fakeId].map((id) => ({ actionType: 'sanity.action.document.delete', publishedId: id })) } })
  assert.equal(gone.status, 200, JSON.stringify(gone.json))
  // The real asset still gets its URL, for the file its id names.
  const real = await call('GET', `/p/${pid}/v1/assets/private-url/production/${privateAssetId}`)
  assert.equal(real.status, 200)
  assert.ok(real.json.url.includes(`/files/private/${pid}/${privateFile}?`))
  assert.deepEqual(privateFileOfAssetId(`private-image-${'a'.repeat(40)}-800x600-jpg`), { file: `${'a'.repeat(40)}-800x600.jpg`, type: 'separe.imageAsset' })
  assert.equal(privateFileOfAssetId('private-file-../../x-pdf'), null)
})

test('leak: webhooks without includePrivate never receive private documents, even through projections', async () => {
  const mk = async (body: Record<string, unknown>) => (await call('POST', `/v1/projects/${pid}/hooks`, { body: { url: 'http://hooks.test/x', ...body } })).json.hook.id as string
  const publicHook = await mk({ name: 'site', projection: '{_id, "lead": lead->, "leadName": lead->name, "note": note->text}' })
  const privateHook = await mk({ name: 'crm', includePrivate: true, projection: '{_id, _type, "name": name}' })
  const bodies = (id: string) => (app.admin.db.prepare('SELECT operation, body FROM webhook_deliveries WHERE webhook_id = ?').all(id) as { operation: string; body: string }[])
    .map((r) => ({ op: r.operation, ...JSON.parse(r.body) }))
  // Public change with a projection that dereferences private docs → nulls.
  await call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'post-1', patch: { set: { title: 'Hello 2' } } }, { actionType: 'sanity.action.document.publish', publishedId: 'post-1' }] } })
  const pubBody = bodies(publicHook).find((b) => b._id === 'post-1')!
  assert.deepEqual([pubBody.lead, pubBody.leadName, pubBody.note], [null, null, null])
  // Private changes (status change, editor publish of a secret note) only reach the opted-in hook.
  await call('PATCH', `/p/${pid}/v1/forms/production/lead/submissions`, { body: { ids: [leadId], status: 'in_progress' } })
  await call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: noteId, patch: { set: { text: 'still secret' } } }, { actionType: 'sanity.action.document.publish', publishedId: noteId }] } })
  assert.ok(!bodies(publicHook).some((b) => b._id === leadId || b._id === noteId))
  assert.ok(bodies(privateHook).some((b) => b._id === leadId && b.name === 'Alice Secret'))
  assert.ok(bodies(privateHook).some((b) => b._id === noteId))
  assert.ok(!JSON.stringify(bodies(publicHook)).includes('secret'))
})

test('leak: write-only (content:create) tokens cannot read back anything, not even what they wrote', async () => {
  const bad = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 'x', permissions: ['content:create'], types: { read: ['*'], write: ['post'] } } })
  assert.equal(bad.status, 400, 'public types are refused')
  assert.equal((await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 'x', permissions: ['content:create'] } })).status, 400)
  const t = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 'website form', permissions: ['content:create'], types: { read: ['*'], write: ['lead', 'serverLead'] } } })
  assert.equal(t.status, 201)
  const wo = t.json.secret
  assert.deepEqual(t.json.token.types.write, ['lead', 'serverLead'])
  const m = (mutations: unknown[], qs = '') => call('POST', `/p/${pid}/v1/data/mutate/production${qs}`, { token: wo, body: { mutations } })
  // Create works, returns ids only (no bodies even when asked).
  const created = await m([{ create: { _type: 'lead', name: 'Carol', email: 'carol@secret.test', agree: true } }], '?returnDocuments=true')
  assert.equal(created.status, 200, JSON.stringify(created.json))
  const newId = created.json.results[0].id
  assert.equal(created.json.documents, undefined)
  assert.equal((app.store.load(app.dataset(app.project(pid), 'production')).get(newId)!._submission as any).via, 'token', 'metadata is stamped server-side')
  const forged = await m([{ create: { _type: 'lead', name: 'F', email: 'f@x.test', _submission: { status: 'resolved', ip: 'x' } } }])
  assert.equal((app.store.load(app.dataset(app.project(pid), 'production')).get(forged.json.results[0].id)!._submission as any).status, 'new', 'cannot be forged')
  const dry = await m([{ create: { _type: 'lead', name: 'Dry', email: 'dry@secret.test' } }], '?dryRun=true')
  assert.equal(dry.json.documents, undefined)
  // Reads: all refused.
  const qs = new URLSearchParams({ query: '*[_type == "lead"]' })
  assert.equal((await call('GET', `/p/${pid}/v1/data/query/production?${qs}`, { token: wo })).status, 403)
  assert.equal((await call('GET', `/p/${pid}/v1/data/query/production?query=*[_type=="post"]`, { token: wo })).status, 403, 'not even public content')
  assert.equal((await call('POST', `/p/${pid}/v1/data/query/production`, { token: wo, body: { query: 'count(*)' } })).status, 403)
  assert.equal((await call('GET', `/p/${pid}/v1/data/doc/production/${newId}`, { token: wo })).status, 403)
  assert.equal((await call('GET', `/p/${pid}/v1/data/info/production/${newId}`, { token: wo })).status, 403)
  assert.equal((await call('GET', `/p/${pid}/v1/data/history/production/documents/${newId}`, { token: wo })).status, 403)
  assert.equal((await call('GET', `/p/${pid}/v1/forms/production`, { token: wo })).status, 403)
  assert.equal((await call('GET', `/p/${pid}/v1/assets/private-url/production/${privateAssetId}`, { token: wo })).status, 403)
  assert.equal((await call('GET', `/v1/projects/${pid}/schema`, { token: wo })).status, 403)
  // No id choice, no createIfNotExists, no updates, no deletes, no queries-by-patch: none of them can answer "exists?".
  assert.equal((await m([{ create: { _id: leadId, _type: 'lead', name: 'x', email: 'x@x.test' } }])).status, 400)
  for (const mut of [{ createIfNotExists: { _id: leadId, _type: 'lead' } }, { createOrReplace: { _id: leadId, _type: 'lead' } }, { patch: { id: leadId, set: { name: 'pwned' } } }, { patch: { id: 'does-not-exist', set: { name: 'x' } } },
    { patch: { query: '*[_type == "lead" && email == "alice@secret.test"]', set: { name: 'x' } } }, { patch: { query: '*[_type == "lead" && email == "nobody"]', set: { name: 'x' } } },
    { delete: { id: leadId } }, { delete: { id: 'does-not-exist' } }]) {
    const r = await m([mut])
    assert.equal(r.status, 403, JSON.stringify(mut))
    assert.equal(r.json.error.code, 'write_only_token')
  }
  assert.equal((await m([{ create: { _type: 'post', title: 'spam' } }])).status, 403, 'public types are not creatable')
  assert.equal((await m([{ create: { _type: 'secretNote', text: 'x' } }])).status, 403, 'only the allow-listed private types')
  // Reference validation does not distinguish an existing private document from a missing one.
  const viaNote = await m([{ create: { _type: 'lead', name: 'R', email: 'r@x.test', relatedPost: noteId } }])
  const viaNothing = await m([{ create: { _type: 'lead', name: 'R', email: 'r@x.test', relatedPost: 'no-such-doc' } }])
  assert.equal(viaNote.status, viaNothing.status)
  assert.deepEqual(viaNote.json.error?.details?.map((d: any) => d.code), viaNothing.json.error?.details?.map((d: any) => d.code))
  // Actions: create only, never with an id.
  const act = (actions: unknown[]) => call('POST', `/p/${pid}/v1/data/actions/production`, { token: wo, body: { actions } })
  assert.equal((await act([{ actionType: 'sanity.action.document.create', attributes: { _type: 'lead', name: 'A', email: 'a@x.test' } }])).status, 200)
  assert.equal((await act([{ actionType: 'sanity.action.document.create', publishedId: 'chosen', attributes: { _type: 'lead' } }])).status, 400)
  assert.equal((await act([{ actionType: 'sanity.action.document.publish', publishedId: newId }])).status, 403)
  assert.equal((await act([{ actionType: 'sanity.action.document.delete', publishedId: newId }])).status, 403)
  // MCP: no tools at all.
  const mcp = await call('POST', '/mcp?toolsets=all', { token: wo, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  assert.deepEqual(mcp.json.result.tools, [])
  const qr = await call('POST', '/mcp?toolsets=all', { token: wo, body: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'query', arguments: { query: '*[_type=="lead"]' } } } })
  assert.equal(qr.json.result.isError, true)
  assert.ok(!qr.json.result.content[0].text.includes('Alice'))
  // MCP resources/prompts (separe://doc/{id}, recent docs) and the initialize schema digest are closed too.
  const rpc = async (method: string, params?: unknown) => (await call('POST', '/mcp?toolsets=all', { token: wo, body: { jsonrpc: '2.0', id: 3, method, params } })).json
  for (const [method, params] of [['resources/list'], ['resources/read', { uri: `separe://doc/${leadId}` }], ['resources/read', { uri: 'separe://schema' }], ['prompts/list']] as const) {
    const r = await rpc(method, params)
    assert.ok(r.error && !r.result, `${method} must fail for write-only tokens`)
    assert.ok(!JSON.stringify(r).includes('Alice') && !JSON.stringify(r).includes('internalNote'))
  }
  const init = await rpc('initialize', { protocolVersion: '2025-06-18' })
  assert.ok(!init.result.instructions.includes('lead') && !init.result.instructions.includes('secretNote'))
  // The forms endpoint accepts the token for requireToken forms (the recommended server-action setup).
  assert.equal((await submit('serverLead', { email: 'srv@site.test' })).status, 401)
  const srv = await call('POST', `/p/${pid}/v1/forms/production/serverLead`, { token: wo, body: { email: 'srv@site.test' }, headers: { 'x-separe-client-ip': '198.51.100.1' } })
  assert.equal(srv.status, 201)
  assert.deepEqual(Object.keys(srv.json).sort(), ['id', 'ok'])
  const stored = app.store.load(app.dataset(app.project(pid), 'production')).get(srv.json.id)!
  assert.equal((stored._submission as any).via, 'token')
  assert.equal((stored._submission as any).ip, hashIp('198.51.100.1', pid))
  // A token that only creates `serverLead`/`lead` cannot submit other forms.
  assert.equal((await call('POST', `/p/${pid}/v1/forms/production/plainLead`, { token: wo, body: { email: 'x@y.test' } })).status, 403)
})

test('leak: content:read agents see private data over MCP (positive control) with private markers', async () => {
  // WS-S (TES-217 R-01): tokens read private types only when granted (named in types.read).
  const t = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 'agent', permissions: ['content:read', 'content:private-fields'], types: { read: ['*', 'lead'] } } }) // TES-865: submissions need content:private-fields
  const tok = t.json.secret
  const list = await call('POST', '/mcp?toolsets=all', { token: tok, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  const names = list.json.result.tools.map((x: any) => x.name)
  assert.ok(names.includes('list_submissions') && !names.includes('update_submission_status'))
  const r = await call('POST', '/mcp?toolsets=all', { token: tok, body: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_submissions', arguments: { type: 'lead', pageSize: 5 } } } })
  const out = JSON.parse(r.json.result.content[0].text)
  assert.ok(out.total >= 1)
  assert.equal(out.submissions[0]._submission.ip, undefined, 'hashed IPs are not handed to agents')
})

test('leak: a reader token scoped to another dataset gets only the public view here', async () => {
  await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'staging', visibility: 'private' } })
  const t = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 'staging reader', permissions: ['content:read'], datasets: ['staging'] } })
  const tok = t.json.secret
  const r = await call('POST', `/p/${pid}/v1/data/query/production`, { token: tok, body: { query: '{"leads": count(*[_type == "lead"]), "notes": *[_type == "secretNote"], "post": *[_id == "post-1"][0]{"n": lead->name}}' } })
  assert.equal(r.status, 200)
  assert.deepEqual(r.json.result, { leads: 0, notes: [], post: { n: null } })
  assert.deepEqual((await call('GET', `/p/${pid}/v1/data/doc/production/${noteId}`, { token: tok })).json.documents, [])
  assert.equal((await call('POST', `/p/${pid}/v1/data/query/production`, { token: tok, body: { query: '*', perspective: 'raw' } })).status, 403)
})

test('meta-validation: strong public→private refs, forms on public types, inline secrets', async () => {
  const base = SCHEMA.types
  const strong = checkSchema({ types: [...base, { name: 'page', type: 'document', fields: [{ name: 'l', type: 'reference', to: [{ type: 'lead' }] }] }] })
  assert.ok(strong.some((i) => /strong reference to private type "lead"/.test(i.message)))
  // Through an object type embedded in a public document as well.
  const nested = checkSchema({ types: [...base, { name: 'box', type: 'object', fields: [{ name: 'l', type: 'reference', to: [{ type: 'lead' }] }] },
    { name: 'page', type: 'document', fields: [{ name: 'b', type: 'box' }] }] })
  assert.ok(nested.some((i) => /strong reference to private type/.test(i.message)))
  assert.deepEqual(checkSchema({ types: [...base, { name: 'page', type: 'document', fields: [{ name: 'l', type: 'reference', to: [{ type: 'lead' }], weak: true }] }] }), [])
  const pubForm = checkSchema({ types: [{ name: 'contact', type: 'document', fields: [{ name: 'email', type: 'email' }], form: { enabled: true } }] })
  assert.ok(pubForm.some((i) => /Form types must be private/.test(i.message)))
  const inline = await call('PATCH', `/v1/projects/${pid}/forms/captchaLead`, { body: { captcha: { provider: 'turnstile', secretEnv: '0x4AAAA-secret' } } })
  assert.equal(inline.status, 400)
  assert.ok(inline.json.error.details.some((i: any) => /secretEnv/.test(i.message)))
  const svg = checkSchema({ types: [{ name: 'contact', type: 'document', visibility: 'private', fields: [], form: { enabled: true, accept: 'image/svg+xml' } }] })
  assert.ok(svg.some((i) => /SVG/.test(i.message)))
  const narrow = checkSchema({ types: [{ name: 'contact', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'email', validation: { required: true } }, { name: 'note', type: 'text' }],
    form: { enabled: true, fields: ['note'] } }] })
  assert.ok(narrow.some((i) => /Required field "email" is missing/.test(i.message)), 'allow-lists must include required fields')
  // 0.17: operational settings and variants are not schema.
  const ops = checkSchema({ types: [{ name: 'contact', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'email' }], form: { enabled: true, retentionDays: 30, forms: [] } }] })
  assert.ok(ops.some((i) => i.path === 'types[0].form.retentionDays' && /form setting/.test(i.message)), JSON.stringify(ops))
  assert.ok(ops.some((i) => i.path === 'types[0].form.forms' && /Unknown form option/.test(i.message)))
  const honey = checkSchema({ types: [{ name: 'contact', type: 'document', visibility: 'private', fields: [{ name: 'website', type: 'url' }], form: { enabled: true, honeypot: 'website' } }] })
  assert.ok(honey.some((i) => /honeypot/.test(i.message)))
})

// =====================================================================================================================
// Part 2: the form endpoint.
// =====================================================================================================================

test('form: JSON submission stores a private published document with _submission metadata', async () => {
  const r = await submit('lead', contact({ _formTitle: 'Chcem konzultáciu' }), { ip: '192.0.2.10', headers: { 'user-agent': 'TestAgent/1' } })
  assert.equal(r.status, 201, JSON.stringify(r.json))
  assert.deepEqual(Object.keys(r.json).sort(), ['id', 'ok'])
  const d = app.store.load(app.dataset(app.project(pid), 'production')).get(r.json.id)!
  const m = d._submission as any
  assert.equal(d._type, 'lead')
  assert.equal(m.status, 'new')
  assert.equal(m.form, undefined, '0.17: no form variants')
  assert.equal(m.formTitle, 'Chcem konzultáciu')
  assert.equal(m.page, '/kontakt')
  assert.equal(m.userAgent, 'TestAgent/1')
  assert.equal(m.via, 'anonymous')
  assert.equal(d.agree, true, '"on" from a checkbox becomes true')
  assert.deepEqual(m.consents.map((x: any) => [x.field, x.text]), [['agree', 'I agree to be contacted about my request.']])
  // IP: salted (keyed) SHA-256, never the raw address.
  const expected = createHmac('sha256', createHmac('sha256', process.env.SEPARE_SECRET_KEY!).update('separe:ip-hash').digest()).update(`${pid}\n192.0.2.10`).digest('hex').slice(0, 32)
  assert.equal(m.ip, expected)
  assert.ok(!JSON.stringify(d).includes('192.0.2.10'))
  // Queryable for readers; Submissions/Structure builder can filter on these plain fields.
  const owner = await query('{"new": count(*[_type == "lead" && _submission.status == "new"]), "pages": array::compact(array::unique(*[_type == "lead"]._submission.page))}', {}, {})
  assert.ok(owner.json.result.new >= 2)
  assert.deepEqual(owner.json.result.pages, ['/kontakt'])
})

// TES-470 (hard rule 3): a submission is committed through ContentService, so the commit listeners (activity, live
// events, plugins) see it; the activity event keeps no title, IP address or user agent (the form stores none of them).
test('form: a submission reaches the commit listeners; its activity event has no title, IP or user agent', async () => {
  const seen: { author: string; kinds: string[]; private: boolean[] }[] = []
  const listener = (_ctx: unknown, w: any) => seen.push({ author: w.author, kinds: [...w.kinds.values()], private: w.upserts.map((d: any) => d._type === 'lead' || d.private === true) })
  const off = app.content.listen({ name: 'test', drafts: true, inTransaction: false, run: listener })
  try {
    const r = await submit('lead', contact(), { ip: '192.0.2.44', headers: { 'user-agent': 'ListenerAgent/1' } })
    assert.equal(r.status, 201, JSON.stringify(r.json))
    assert.deepEqual(seen, [{ author: 'form:lead', kinds: ['submit'], private: [true] }])
    const ev = app.activity.store.latest({ projectId: pid }, 20).find((e) => e.target.id === r.json.id)
    assert.ok(ev, 'recorded in the activity log')
    assert.equal(ev.action, 'document.created')
    assert.equal(ev.docType, 'lead')
    assert.equal(ev.actor.kind, 'anonymous')
    assert.equal(ev.target.label, null, 'private: no title')
    assert.equal(ev.ip, null)
    assert.equal(ev.userAgent, null)
    assert.ok(!JSON.stringify(ev).includes('192.0.2') && !JSON.stringify(ev).includes('Alice'))
  } finally { off() }
})

test('form: allow-list, unknown fields, readOnly, form keys, validation and consent', async () => {
  const unk = await submit('lead', contact({ isAdmin: true }))
  assert.equal(unk.status, 422)
  assert.equal(unk.json.error.code, 'unknown_field')
  assert.deepEqual(unk.json.error.details.fields, ['isAdmin'])
  assert.equal((await submit('lead', contact({ internalNote: 'x' }))).json.error.code, 'unknown_field', 'readOnly fields are not accepted')
  assert.equal((await submit('lead', contact({ _submission: { status: 'resolved' } }))).json.error.code, 'unknown_field', 'system metadata cannot be forged')
  // 0.17: form variants are gone: `_form` is an unknown input like any other.
  assert.equal((await submit('plainLead', { _form: 'contact', email: 'a@b.test' })).json.error.code, 'unknown_field')
  const invalid = await submit('lead', contact({ email: 'not-an-email' }))
  assert.equal(invalid.status, 422)
  assert.equal(invalid.json.error.code, 'validation_failed')
  assert.equal(invalid.json.error.details[0].path, 'email')
  assert.equal(invalid.json.error.details[0].received, undefined, 'input is not reflected back')
  const missing = await submit('lead', contact({ name: '' }))
  assert.equal(missing.json.error.details[0].path, 'name')
  const noConsent = await submit('lead', contact({ agree: false }))
  assert.equal(noConsent.json.error.code, 'consent_required')
  assert.equal((await submit('lead', contact({ attachment: privateAssetId }))).json.error.code, 'file_upload_required', 'cannot attach an existing (someone else\'s) private file')
  assert.equal((await submit('nosuch', { a: 1 })).status, 404)
  assert.equal((await submit('secretNote', { text: 'x' })).status, 404, 'private types without a form are not writable')
  assert.equal((await submit('post', { title: 'x' })).status, 404)
  assert.equal((await call('POST', `/p/${pid}/v1/forms/production/lead`, { anon: true, raw: '{bad', headers: { 'content-type': 'application/json', 'x-forwarded-for': nextIp() } })).status, 400)
  assert.equal((await call('POST', `/p/${pid}/v1/forms/production/lead`, { anon: true, raw: 'x', headers: { 'content-type': 'text/xml', 'x-forwarded-for': nextIp() } })).status, 415)
})

test('form: honeypot submissions get a convincing 201 but are never stored', async () => {
  const before = app.store.load(app.dataset(app.project(pid), 'production')).size
  const r = await submit('lead', contact({ website: 'http://spam.example' }))
  assert.equal(r.status, 201)
  assert.match(r.json.id, /^[0-9a-f-]{36}$/)
  assert.equal(app.store.load(app.dataset(app.project(pid), 'production')).size, before)
})

test('form: captcha verification (mocked fetch): fail closed, missing token, rejected, accepted, low score', async () => {
  const realFetch = globalThis.fetch
  const seen: { url: string; body: string }[] = []
  let reply: Record<string, unknown> = { success: true }
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    seen.push({ url: String(url), body: String(init.body) })
    return new Response(JSON.stringify(reply), { headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  try {
    delete process.env.TEST_TURNSTILE_SECRET
    assert.equal((await submit('captchaLead', { email: 'a@b.test', 'cf-turnstile-response': 'tok' })).status, 503, 'no secret configured → refuse')
    process.env.TEST_TURNSTILE_SECRET = 'turnstile-secret'
    const noTok = await submit('captchaLead', { email: 'a@b.test' })
    assert.equal(noTok.status, 400)
    assert.equal(noTok.json.error.code, 'captcha_failed')
    reply = { success: false, 'error-codes': ['invalid-input-response'] }
    assert.equal((await submit('captchaLead', { email: 'a@b.test', 'cf-turnstile-response': 'bad' })).json.error.code, 'captcha_failed')
    reply = { success: true }
    const ok = await submit('captchaLead', { email: 'a@b.test', 'cf-turnstile-response': 'good-token' }, { ip: '192.0.2.55' })
    assert.equal(ok.status, 201)
    const last = seen.at(-1)!
    assert.equal(last.url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify')
    const sent = new URLSearchParams(last.body)
    assert.deepEqual([sent.get('secret'), sent.get('response'), sent.get('remoteip')], ['turnstile-secret', 'good-token', '192.0.2.55'])
    assert.equal(app.store.load(app.dataset(app.project(pid), 'production')).get(ok.json.id)!['cf-turnstile-response'], undefined, 'captcha tokens are not stored')
    // reCAPTCHA v3 score threshold.
    process.env.TEST_RECAPTCHA_SECRET = 'rc-secret'
    reply = { success: true, score: 0.3 }
    assert.equal((await submit('recaptchaLead', { email: 'a@b.test', 'g-recaptcha-response': 't' })).json.error.code, 'captcha_failed')
    reply = { success: true, score: 0.9 }
    assert.equal((await submit('recaptchaLead', { email: 'a@b.test', 'g-recaptcha-response': 't' })).status, 201)
    assert.equal(seen.at(-1)!.url, 'https://www.google.com/recaptcha/api/siteverify')
    // Provider outage → 503, never a silent accept.
    globalThis.fetch = (async () => { throw new Error('network down') }) as typeof fetch
    assert.equal((await submit('captchaLead', { email: 'a@b.test', 'cf-turnstile-response': 'x' })).status, 503)
  } finally {
    globalThis.fetch = realFetch
  }
})

test('form: rate limit per IP and form type (429 + Retry-After)', async () => {
  const ip = '198.51.100.77'
  for (let i = 0; i < 3; i++) assert.equal((await submit('lead', contact({ email: `r${i}@x.test` }), { ip })).status, 201)
  const limited = await submit('lead', contact(), { ip })
  assert.equal(limited.status, 429)
  assert.equal(limited.json.error.code, 'rate_limited')
  assert.ok(Number(limited.headers.get('retry-after')) > 0)
  // TES-470: the limit answers before the body is read (a flood of large uploads costs no reading).
  let pulled = 0
  const stream = new ReadableStream<Uint8Array>({ pull(ctl) { pulled++; ctl.enqueue(new TextEncoder().encode('{"email":"slow@x.test"}')); ctl.close() } }, { highWaterMark: 0 })
  const res = await http.request(`http://cms.test/p/${pid}/v1/forms/production/lead`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: stream, duplex: 'half' } as RequestInit)
  assert.equal(res.status, 429)
  assert.equal(pulled, 0, 'the body was not read')
  assert.equal((await submit('plainLead', { email: 'other@x.test' }, { ip })).status, 201, 'separate bucket per form type')
  assert.equal((await submit('lead', contact(), { ip: '198.51.100.78' })).status, 201, 'other visitors are unaffected')
})

test('form: TES-598 the rate limit counts an IPv6 /64 as one client; the stored hash stays the address', async () => {
  for (let i = 1; i <= 3; i++) assert.equal((await submit('lead', contact({ email: `v6${i}@x.test` }), { ip: `2001:db8:77:1::${i}` })).status, 201)
  const limited = await submit('lead', contact(), { ip: '2001:db8:77:1:ffff:ffff:ffff:4' })
  assert.equal(limited.status, 429, 'another address of the same /64 shares the limit')
  assert.equal((await submit('lead', contact(), { ip: '2001:db8:77:2::1' })).status, 201, 'the next /64 is another client')
  const sub = await submit('lead', contact({ email: 'v6meta@x.test' }), { ip: '2001:db8:77:3::5' })
  assert.equal(sub.status, 201)
  const stored = app.store.load(app.dataset(app.project(pid), 'production')).get(sub.json.id)!
  assert.equal((stored._submission as any).ip, hashIp('2001:db8:77:3::5', pid))
})

test('form: origin allow-list and CORS preflight', async () => {
  const evil = await submit('lead', contact(), { headers: { origin: 'https://evil.test' } })
  assert.equal(evil.status, 403)
  assert.equal(evil.json.error.code, 'origin_not_allowed')
  // TES-720: the form has origins of its own, so the project's CORS origins do not apply: the hint says so.
  assert.equal(evil.json.error.details.allowedBy, 'form.origins')
  assert.match(evil.json.error.hint, /only its own origins \(https:\/\/site\.test\)/)
  assert.doesNotMatch(evil.json.error.hint, /CORS/)
  const good = await submit('lead', contact(), { headers: { origin: 'https://site.test' } })
  assert.equal(good.status, 201)
  assert.equal(good.headers.get('access-control-allow-origin'), 'https://site.test')
  const pre = await call('OPTIONS', `/p/${pid}/v1/forms/production/lead`, { anon: true, headers: { origin: 'https://site.test', 'access-control-request-method': 'POST' } })
  assert.equal(pre.status, 204)
  assert.match(pre.headers.get('access-control-allow-headers')!, /Idempotency-Key/)
  assert.equal((await call('OPTIONS', `/p/${pid}/v1/forms/production/lead`, { anon: true, headers: { origin: 'https://evil.test' } })).status, 403)
  // Without form.origins the project CORS list applies.
  assert.equal((await submit('plainLead', { email: 'a@b.test' }, { headers: { origin: 'https://other.test' } })).status, 403)
  await call('POST', `/v1/projects/${pid}/cors`, { body: { origin: 'https://other.test' } })
  assert.equal((await submit('plainLead', { email: 'a@b.test' }, { headers: { origin: 'https://other.test' } })).status, 201)
  // A logged-in Studio session gives a same-site POST no extra power (cookies are ignored, no CSRF needed).
  const sess = await call('POST', `/p/${pid}/v1/forms/production/serverLead`, { body: { email: 'x@y.test' }, headers: { 'x-forwarded-for': nextIp() } })
  assert.equal(sess.status, 401)
})

test('form: multipart files: private storage, size, type, count, wrong field', async () => {
  const send = (fill: (fd: FormData) => void, ip = nextIp()) => {
    const fd = new FormData()
    for (const [k, v] of Object.entries(contact())) fd.set(k, String(v))
    fill(fd)
    return call('POST', `/p/${pid}/v1/forms/production/lead`, { anon: true, raw: fd, headers: { 'x-forwarded-for': ip } })
  }
  const ok = await send((fd) => { fd.append('photos', new File([png], 'a.png', { type: 'image/png' })); fd.append('photos', new File([png], 'b.png')) })
  assert.equal(ok.status, 201, JSON.stringify(ok.json))
  const raw = app.store.load(app.dataset(app.project(pid), 'production'))
  const d = raw.get(ok.json.id)!
  assert.equal((d.photos as any[]).length, 2)
  const img = raw.get((d.photos as any[])[0].asset._ref)!
  assert.equal(img._type, 'separe.imageAsset')
  assert.equal(img.private, true)
  assert.equal(img.url, null)
  assert.ok(existsSync(join(dir, 'blobs', 'private', pid, String(img.path).replace('private/', ''))))
  assert.ok(!existsSync(join(dir, 'blobs', pid, 'images', String(img.path).replace('private/', ''))), 'nothing under the public blob prefix')
  const big = await send((fd) => fd.set('attachment', new File([new Uint8Array(600 * 1024).fill(32)], 'big.pdf')))
  assert.equal(big.status, 413)
  const zip = await send((fd) => fd.set('attachment', new File([new Uint8Array([0x50, 0x4b, 3, 4, 0, 0])], 'x.pdf', { type: 'application/pdf' })))
  assert.equal(zip.status, 415, 'type is sniffed from bytes, not trusted from the client')
  const svg = await send((fd) => fd.set('attachment', new File(['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'], 'x.svg', { type: 'image/svg+xml' })))
  assert.equal(svg.status, 415)
  const many = await send((fd) => { for (let i = 0; i < 4; i++) fd.append('photos', new File([png], `${i}.png`)) })
  assert.equal(many.status, 413)
  const wrong = await send((fd) => fd.set('message', new File([pdf], 'x.pdf')))
  assert.equal(wrong.status, 422)
  const unknownFile = await send((fd) => fd.set('evil', new File([pdf], 'x.pdf')))
  assert.equal(unknownFile.json.error.code, 'unknown_field')
  const empty = await send((fd) => fd.set('attachment', new File([], '')))
  assert.equal(empty.status, 201, 'an empty file input (nothing chosen) is ignored')
})

test('form: Idempotency-Key returns the first result instead of a duplicate', async () => {
  const key = 'retry-123'
  const a = await submit('lead', contact({ email: 'idem@x.test' }), { headers: { 'idempotency-key': key } })
  const b = await submit('lead', contact({ email: 'idem@x.test' }), { headers: { 'idempotency-key': key } })
  assert.equal(a.status, 201)
  assert.equal(b.status, 200)
  assert.equal(b.json.id, a.json.id)
  assert.equal(b.json.replayed, true)
  const n = [...app.store.load(app.dataset(app.project(pid), 'production')).values()].filter((d) => d.email === 'idem@x.test').length
  assert.equal(n, 1)
  assert.equal((await submit('lead', contact(), { headers: { 'idempotency-key': 'bad key\n' } })).status, 400)
})

test('TES-619: overlapping posts with one Idempotency-Key store one submission; a failed one releases the key', async () => {
  const realFetch = globalThis.fetch
  let open!: () => void
  const gate = new Promise<void>((r) => { open = r })
  let verdict = false
  globalThis.fetch = (async () => { await gate; return new Response(JSON.stringify({ success: verdict }), { headers: { 'content-type': 'application/json' } }) }) as typeof fetch
  process.env.TEST_TURNSTILE_SECRET = 'turnstile-secret'
  const post = (key: string) => submit('captchaLead', { email: 'overlap@x.test', 'cf-turnstile-response': 'tok' }, { headers: { 'idempotency-key': key } })
  const count = () => [...app.store.load(app.dataset(app.project(pid), 'production')).values()].filter((d) => d.email === 'overlap@x.test').length
  try {
    // The first post waits for the captcha; a second one with the key is refused, not stored twice.
    const first = post('overlap-1')
    await new Promise((r) => setTimeout(r, 20))
    const pending = post('overlap-1')
    await new Promise((r) => setTimeout(r, 20))
    verdict = true
    open()
    const [a, second] = await Promise.all([first, pending])
    assert.equal(a.status, 201, a.text)
    assert.equal(second.status, 409, second.text)
    assert.equal(second.json.error.code, 'idempotency_in_progress')
    assert.ok(second.json.error.hint)
    const again = await post('overlap-1')
    assert.deepEqual([again.status, again.json.id, again.json.replayed], [200, a.json.id, true])
    assert.equal(count(), 1)
    // A post that fails (the captcha refuses it) leaves no claim: the retry with the same key is stored.
    verdict = false
    assert.equal((await post('overlap-2')).json.error.code, 'captcha_failed')
    verdict = true
    assert.equal((await post('overlap-2')).status, 201)
    assert.equal(count(), 2)
    assert.equal((app.admin.db.prepare("SELECT COUNT(*) AS n FROM form_idempotency WHERE document_id = ''").get() as { n: number }).n, 0, 'no claim is left behind')
  } finally {
    globalThis.fetch = realFetch
    delete process.env.TEST_TURNSTILE_SECRET
  }
})

test('form: submitted webhook and email notification (via the Notifier interface)', async () => {
  const hook = (await call('POST', `/v1/projects/${pid}/hooks`, { body: { url: 'http://hooks.test/leads', events: ['submitted'], projection: '{_id, _type, email, "page": _submission.page}' } })).json.hook
  assert.deepEqual(hook.events, ['submitted'])
  assert.equal((await call('POST', `/v1/projects/${pid}/hooks`, { body: { url: 'http://hooks.test/x', events: ['bogus'] } })).status, 400)
  const sent: any[] = []
  setFormNotifier({ async notify(n) { sent.push(n) } })
  const r = await submit('lead', contact({ email: 'hook@x.test' }))
  assert.equal(r.status, 201)
  const rows = app.admin.db.prepare('SELECT operation, body FROM webhook_deliveries WHERE webhook_id = ?').all(hook.id) as { operation: string; body: string }[]
  assert.equal(rows.length, 1)
  assert.equal(rows[0].operation, 'submitted')
  assert.deepEqual(JSON.parse(rows[0].body), { _id: r.json.id, _type: 'lead', email: 'hook@x.test', page: '/kontakt', _operation: 'submitted' })
  await new Promise((res) => setImmediate(res))
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].to, ['sales@site.test'])
  assert.equal(sent[0].formTitle, 'Napíšte nám')
  assert.ok(sent[0].fields.some((f: any) => f.label === 'email' && f.value === 'hook@x.test'))
  assert.match(sent[0].studioUrl, new RegExp(`/admin/p/${pid}/production/submissions/lead/${r.json.id}$`)) // TES-530: the form's dataset
  // The default log notifier never prints submission data.
  const logs: string[] = []
  const orig = console.log
  console.log = (...a: unknown[]) => { logs.push(a.join(' ')) }
  try { await logNotifier.notify(sent[0]) } finally { console.log = orig }
  assert.ok(logs.length === 1 && !logs[0].includes('hook@x.test'))
  setFormNotifier(logNotifier)
})

test('TES-324: notifyIncludeData and notifyWebhook are API fields; false sends a link-only email and no submitted event', async () => {
  const hook = (await call('POST', `/v1/projects/${pid}/hooks`, { body: { url: 'http://hooks.test/leads-324', events: ['submitted'] } })).json.hook
  const deliveries = () => (app.admin.db.prepare('SELECT COUNT(*) AS n FROM webhook_deliveries WHERE webhook_id = ?').get(hook.id) as { n: number }).n
  // Denied without schema:write (a read token), even with the private type in scope.
  const reader = (await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 'reader 324', permissions: ['content:read'], types: { read: ['*', 'lead'] } } })).json.secret
  const denied = await call('PATCH', `/v1/projects/${pid}/forms/lead`, { token: reader, body: { notifyWebhook: false } })
  assert.equal(denied.status, 403)
  // Invalid values are refused with their path.
  const bad = await call('PATCH', `/v1/projects/${pid}/forms/lead`, { body: { notifyIncludeData: 'no' } })
  assert.equal(bad.status, 400)
  assert.equal(bad.json.error.code, 'invalid_form_settings')
  assert.ok(bad.json.error.details.some((d: any) => d.path === 'forms.lead.notify.includeData'), JSON.stringify(bad.json))
  // Off: stored as notify.includeData / notify.webhook false next to the emails.
  const off = await call('PATCH', `/v1/projects/${pid}/forms/lead`, { body: { notifyIncludeData: false, notifyWebhook: false } })
  assert.equal(off.status, 200, JSON.stringify(off.json))
  assert.deepEqual(off.json.settings.notify, { emails: ['sales@site.test'], includeData: false, webhook: false })
  const sent: any[] = []
  setFormNotifier({ async notify(n) { sent.push(n) } })
  const before = deliveries()
  const r = await submit('lead', contact({ email: 'quiet@x.test' }))
  assert.equal(r.status, 201)
  await new Promise((res) => setImmediate(res))
  assert.equal(deliveries(), before, 'no submitted event for this form')
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].fields, [], 'link only, no field values')
  // Changing the emails keeps the flags; null (or true) restores the defaults and drops the keys.
  const emails = await call('PATCH', `/v1/projects/${pid}/forms/lead`, { body: { notify: ['sales@site.test', 'office@site.test'] } })
  assert.deepEqual(emails.json.settings.notify, { emails: ['sales@site.test', 'office@site.test'], includeData: false, webhook: false })
  const on = await call('PATCH', `/v1/projects/${pid}/forms/lead`, { body: { notifyIncludeData: null, notifyWebhook: true, notify: ['sales@site.test'] } })
  assert.deepEqual(on.json.settings.notify, { emails: ['sales@site.test'] })
  const r2 = await submit('lead', contact({ email: 'loud@x.test' }))
  assert.equal(r2.status, 201)
  await new Promise((res) => setImmediate(res))
  assert.equal(deliveries(), before + 1)
  assert.ok(sent[1].fields.some((f: any) => f.value === 'loud@x.test'))
  setFormNotifier(logNotifier)
  await call('DELETE', `/v1/projects/${pid}/hooks/${hook.id}`)
})

test('form: plain HTML form posts redirect (303) or render a no-JS page', async () => {
  const html = { 'content-type': 'application/x-www-form-urlencoded', accept: 'text/html,application/xhtml+xml' }
  const post = (type: string, body: string) => call('POST', `/p/${pid}/v1/forms/production/${type}`, { anon: true, raw: body, headers: { ...html, 'x-forwarded-for': nextIp() } })
  const ok = await post('htmlLead', 'email=a%40b.test')
  assert.equal(ok.status, 303)
  assert.equal(ok.headers.get('location'), 'https://site.test/thanks')
  const bad = await post('htmlLead', 'email=nope')
  assert.equal(bad.status, 303)
  assert.equal(bad.headers.get('location'), 'https://site.test/oops?error=validation_failed')
  const page = await post('plainLead', 'email=a%40b.test')
  assert.equal(page.status, 201)
  assert.match(page.text, /Thank you/)
  const err = await post('plainLead', 'email=a%40b.test&x=%3Cscript%3E')
  assert.equal(err.status, 422)
  assert.ok(!err.text.includes('<script>'), 'error pages escape input')
})

test('submissions API: summaries, bulk status, export, erase', async () => {
  const s = await call('GET', `/p/${pid}/v1/forms/production`)
  assert.equal(s.status, 200)
  const lead = s.json.forms.find((f: any) => f.type === 'lead')
  assert.ok(lead.total > 0 && lead.byForm === undefined)
  assert.equal(lead.statuses[0].value, 'new')
  assert.ok(lead.unread > 0)
  const list = await call('GET', `/p/${pid}/v1/forms/production/lead/submissions?status=new`)
  assert.ok(list.json.submissions.length && list.json.submissions.every((d: any) => d._submission.status === 'new'))
  assert.equal((await call('PATCH', `/p/${pid}/v1/forms/production/lead/submissions`, { body: { ids: [leadId], status: 'closed' } })).status, 422)
  const upd = await call('PATCH', `/p/${pid}/v1/forms/production/lead/submissions`, { body: { ids: [leadId], status: 'resolved' } })
  assert.equal(upd.json.updated, 1)
  assert.equal((app.store.load(app.dataset(app.project(pid), 'production')).get(leadId)!._submission as any).status, 'resolved')
  // CSV export neutralizes spreadsheet formulas.
  await submit('lead', contact({ name: '=HYPERLINK("http://evil")', email: 'csv@x.test' }))
  const csv = await call('GET', `/p/${pid}/v1/forms/production/lead/export?format=csv`)
  assert.match(csv.headers.get('content-disposition')!, /attachment; filename="lead-/)
  assert.match(csv.text, /^id,receivedAt,status,assignee,followUp,formTitle,page,name,email/)
  assert.ok(csv.text.includes(`"'=HYPERLINK(""http://evil"")"`))
  assert.equal((await call('GET', `/p/${pid}/v1/forms/production/lead/export`, { anon: true })).status, 401)
  // 0.54: one submission (the Submissions screen's Export action), as JSON and CSV, named after it; ids is limited.
  const one = await call('GET', `/p/${pid}/v1/forms/production/lead/export?format=json&ids=${leadId}`)
  assert.equal(one.status, 200)
  assert.deepEqual(one.json.map((d: any) => d._id), [leadId])
  assert.match(one.headers.get('content-disposition')!, new RegExp(`filename="lead-${leadId}\\.json"`))
  const oneCsv = await call('GET', `/p/${pid}/v1/forms/production/lead/export?format=csv&ids=${leadId}`)
  assert.equal(oneCsv.text.trim().split('\n').length, 2, 'header and one row')
  assert.equal((await call('GET', `/p/${pid}/v1/forms/production/lead/export?ids=${Array.from({ length: 1001 }, (_, i) => 'x' + i).join(',')}`)).status, 400)
  assert.equal((await call('GET', `/p/${pid}/v1/forms/production/lead/export?ids=${leadId}`, { anon: true })).status, 401)
  // Erase: document, history, transaction payloads and the private file are gone.
  const ds = app.dataset(app.project(pid), 'production')
  const blob = join(dir, 'blobs', 'private', pid, privateFile)
  assert.ok(existsSync(blob))
  const del = await call('POST', `/p/${pid}/v1/forms/production/lead/submissions/delete`, { body: { ids: [leadId] } })
  assert.equal(del.json.deleted, 1)
  assert.equal(app.store.load(ds).get(leadId), undefined)
  assert.equal(app.store.load(ds).get(privateAssetId), undefined)
  assert.deepEqual(app.store.history(ds, leadId, 10), [])
  assert.ok(!existsSync(blob))
  const tx = app.admin.db.prepare('SELECT mutations FROM transactions WHERE dataset_id = ? AND document_ids LIKE ?').all(ds.id, `%${leadId}%`) as { mutations: string }[]
  assert.ok(tx.length > 0 && tx.every((t) => !t.mutations.includes('Alice')))
})

test('TES-799: submissions filter by period and the form\'s own fields with facets; one search across forms; errors and denials', async () => {
  for (const name of ['Tes799 Ana', 'Tes799 Ana', 'Tes799 Bo']) assert.equal((await submit('lead', contact({ name, email: 'tes799@x.test' }))).status, 201)
  assert.equal((await submit('plainLead', { email: 'tes799@plain.test' })).status, 201)
  const L = `/p/${pid}/v1/forms/production/lead/submissions`
  // A field filter (any of the values), with the facets of the form's text fields under the other filters.
  const ana = await call('GET', `${L}?q=tes799&field.name=${encodeURIComponent('Tes799 Ana')}&facets=1`)
  assert.equal(ana.status, 200, ana.text)
  assert.equal(ana.json.total, 2)
  assert.deepEqual(ana.json.facets.name, [{ value: 'Tes799 Ana', count: 2 }, { value: 'Tes799 Bo', count: 1 }], 'a field\'s facets leave out its own filter')
  assert.equal((await call('GET', `${L}?q=tes799&field.name=${encodeURIComponent('Tes799 Ana,Tes799 Bo')}`)).json.total, 3)
  // The period: received from / to.
  const hourAgo = new Date(Date.now() - 3_600_000).toISOString()
  assert.equal((await call('GET', `${L}?q=tes799&from=${hourAgo}`)).json.total, 3)
  assert.equal((await call('GET', `${L}?q=tes799&to=2020-01-01`)).json.total, 0)
  // Machine-readable errors: an unknown field, a field that is no filter field (long text), a bad date.
  const bad = await call('GET', `${L}?field.nope=x`)
  assert.equal(bad.status, 400)
  assert.ok(bad.json.error.hint)
  assert.ok(bad.json.error.details.fields.includes('name'))
  assert.equal((await call('GET', `${L}?field.message=x`)).status, 400)
  assert.equal((await call('GET', `${L}?from=soon`)).json.error.code, 'bad_request')
  // The export follows the same filters.
  const exp = await call('GET', `/p/${pid}/v1/forms/production/lead/export?format=json&q=tes799&field.name=${encodeURIComponent('Tes799 Bo')}`)
  assert.deepEqual(exp.json.map((d: any) => d.name), ['Tes799 Bo'])
  // One search across every form: each submission keeps its type; forms counts the matches per form.
  const all = await call('GET', `/p/${pid}/v1/forms/production/submissions?q=tes799`)
  assert.equal(all.status, 200, all.text)
  assert.equal(all.json.total, 4)
  assert.deepEqual(all.json.forms, { lead: 3, plainLead: 1 })
  assert.ok(all.json.submissions.some((d: any) => d._type === 'plainLead'))
  assert.equal((await call('GET', `/p/${pid}/v1/forms/production/submissions?q=tes799&to=2020-01-01`)).json.total, 0)
  assert.equal((await call('GET', `/p/${pid}/v1/forms/production/submissions?q=tes799&pageSize=1`)).json.submissions.length, 1)
  // MCP: list_submissions with fields and facets, and without type across the forms.
  const reader = (await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 'tes799 reader', permissions: ['content:read', 'content:private-fields'], types: { read: ['*', 'lead', 'plainLead'] } } })).json.secret
  const rpc = async (args: Record<string, unknown>) => (await call('POST', '/mcp?toolsets=all', { token: reader, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_submissions', arguments: args } } })).json.result
  const one = await rpc({ type: 'lead', q: 'tes799', fields: { name: ['Tes799 Bo'] }, facets: true })
  assert.equal(one.isError, false, one.content[0].text)
  assert.equal(one.structuredContent.total, 1)
  assert.equal(one.structuredContent.facets.name.length, 2)
  const across = await rpc({ q: 'tes799' })
  assert.equal(across.structuredContent.total, 4)
  assert.equal((await rpc({ type: 'lead', fields: { nope: ['x'] } })).isError, true)
  // Denials: no credential, and a write-only token.
  assert.equal((await call('GET', `/p/${pid}/v1/forms/production/submissions?q=tes799`, { anon: true })).status, 401)
  const wo = (await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 'tes799 form', permissions: ['content:create'], types: { read: ['*'], write: ['lead'] } } })).json.secret
  assert.equal((await call('GET', `/p/${pid}/v1/forms/production/submissions?q=tes799`, { token: wo })).status, 403)
  assert.equal((await call('GET', `${L}?field.name=x`, { token: wo })).status, 403)
})

test('retention: submissions older than retentionDays are erased with their history', async () => {
  const r = await submit('lead', contact({ email: 'old@x.test' }))
  const ds = app.dataset(app.project(pid), 'production')
  const keep = await submit('lead', contact({ email: 'fresh@x.test' }))
  const later = Date.now() + 31 * 864e5
  // Pretend the fresh one arrived just before the cutoff check runs "later" by aging only the old one.
  const doc = app.store.load(ds).get(r.json.id)!
  const { commitPrivate } = await import('../src/forms/retention.ts')
  const ctx = { project: app.project(pid), ds, access: { principal: { kind: 'anonymous' as const }, projectId: pid, perms: new Set<any>(), datasets: null, types: { read: null, write: null }, writeScopes: [], author: 'test' } }
  commitPrivate(app, ctx, [{ ...doc, _submission: { ...(doc._submission as object), receivedAt: new Date(Date.now() - 40 * 864e5).toISOString() } }], 'test')
  const fresh = app.store.load(ds).get(keep.json.id)!
  commitPrivate(app, ctx, [{ ...fresh, _submission: { ...(fresh._submission as object), receivedAt: new Date(later - 864e5).toISOString() } }], 'test')
  const out = runRetention(app, Date.now())
  assert.ok(out.some((x) => x.type === 'lead' && x.deleted >= 1))
  assert.equal(app.store.load(ds).get(r.json.id), undefined)
  assert.deepEqual(app.store.history(ds, r.json.id, 10), [])
  assert.ok(app.store.load(ds).get(keep.json.id), 'newer submissions are kept')
})

test('studio uploads can be private too (?private=1) and stay off the CDN', async () => {
  png = new Uint8Array(await sharp({ create: { width: 5, height: 3, channels: 3, background: '#0a0' } }).png().toBuffer()) as Uint8Array<ArrayBuffer>
  const up = await call('POST', `/p/${pid}/v1/assets/images/production?private=1&filename=id.png`, { raw: png, headers: { 'content-type': 'image/png' } })
  assert.equal(up.status, 201, JSON.stringify(up.json))
  assert.equal(up.json.document.private, true)
  assert.match(up.json.document._id, /^private-image-/)
  const file = String(up.json.document.path).replace('private/', '')
  assert.equal((await call('GET', `/images/${pid}/production/${file}`, { anon: true })).status, 404)
  assert.deepEqual((await query('*[_id == $id]', { id: up.json.document._id })).json.result, [])
})

test('sdk: client.forms.submit with JSON, FormData (server action) and files', async () => {
  const { createClient } = await import('../sdk/index.js')
  const client = createClient({ apiHost: 'http://cms.test', projectId: pid, dataset: 'production',
    fetch: async (url: string, init?: RequestInit) => http.request(url, { ...init, headers: { ...(init?.headers as Record<string, string>), 'x-forwarded-for': nextIp() } }) })
  const a = await client.forms.submit('lead', { name: 'Sdk', email: 'sdk@x.test', agree: true }, { page: '/c', formTitle: 'Write to us', idempotencyKey: 'sdk-1' })
  assert.equal(a.ok, true)
  const raw = app.store.load(app.dataset(app.project(pid), 'production'))
  assert.deepEqual([(raw.get(a.id)!._submission as any).formTitle, (raw.get(a.id)!._submission as any).page], ['Write to us', '/c'])
  const fd = new FormData()
  fd.set('name', 'Action'); fd.set('email', 'action@x.test'); fd.set('agree', 'on'); fd.set('$ACTION_ID_abc', '')
  const b = await client.forms.submit('lead', fd, { files: { attachment: new File([pdf], 'brief.pdf') } })
  const doc = app.store.load(app.dataset(app.project(pid), 'production')).get(b.id)!
  assert.match((doc.attachment as any).asset._ref, /^private-file-/)
  await assert.rejects(client.forms.submit('lead', { name: 'x', agree: true }), (e: any) => e.status === 422 && e.code === 'validation_failed')
})

test('multisite (WS-C): site-scoped form types record the site; private docs stay hidden per site', async () => {
  const p = await call('PUT', `/v1/projects/${pid}/sites`, { body: { sites: [{ id: 'main', name: 'Main', url: 'https://site.test' }, { id: 'shop', name: 'Shop', url: 'https://shop.test' }] } })
  assert.equal(p.status, 200, JSON.stringify(p.json))
  const schema = (await call('GET', `/v1/projects/${pid}/schema`)).json
  const types = (schema.schema ?? schema).types
  types.push({ name: 'siteLead', type: 'document', visibility: 'private', siteScoped: true, fields: [{ name: 'email', type: 'email' }], form: { enabled: true } })
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types } } })).status, 200)
  const one = await submit('siteLead', { email: 'a@b.test', _site: 'shop' })
  assert.equal(one.status, 201, JSON.stringify(one.json))
  const all = await submit('siteLead', { email: 'b@b.test' })
  const raw = app.store.load(app.dataset(app.project(pid), 'production'))
  assert.deepEqual(raw.get(one.json.id)!._sites, ['shop'])
  assert.deepEqual(raw.get(all.json.id)!._sites, ['main', 'shop'])
  assert.equal((await submit('siteLead', { email: 'a@b.test', _site: 'nope' })).json.error.code, 'unknown_site')
  assert.equal((await submit('plainLead', { email: 'a@b.test', _site: 'shop' })).json.error.code, 'unknown_field')
  assert.deepEqual((await query('*[_type == "siteLead" && "shop" in _sites]')).json.result, [])
  assert.equal((await query('count(*[_type == "siteLead" && "shop" in _sites])', {}, {})).json.result, 2)
})

test('roles (WS-B): a read scope without `lead` hides leads everywhere, even in published reads of a public dataset', async () => {
  const { formSummaries, listSubmissions, submissionType } = await import('../src/forms/submissions.ts')
  const project = app.project(pid)
  const ds = app.dataset(project, 'production')
  const owner = app.admin.listUsers()[0]
  const scoped = (readTypes: string[], more: string[] = []) => ({ project, ds, access: { principal: { kind: 'user' as const, user: owner }, projectId: pid,
    perms: new Set<any>(['content:read', 'content:write', 'content:publish', ...more]), datasets: null, author: owner.id, types: { read: readTypes, write: readTypes }, writeScopes: [] } })
  const blog = scoped(['post', 'author'])
  const leadId2 = (await submit('lead', contact({ email: 'scope@x.test' }))).json.id
  for (const perspective of ['published', 'drafts', 'raw'] as const) {
    assert.equal(app.content.query(blog, 'count(*[_type == "lead"])', {}, perspective).result, 0, perspective)
    assert.equal(app.content.query(blog, '*[_id == $id][0]', { id: leadId2 }, perspective).result, null)
  }
  assert.equal(app.content.query(blog, 'count(*[_type == "post"])', {}, 'published').result, 1, 'public content stays readable')
  assert.deepEqual(app.content.documentsFor(blog, [leadId2]), [null])
  assert.deepEqual(formSummaries(app, blog), [], 'no Submissions screen entries')
  assert.throws(() => submissionType(app, blog, 'lead'), (e: any) => e.code === 'private_type_not_granted' && /Members › Roles/.test(e.hint)) // TES-697: the role reads the schema
  // Private attachments follow the documents that use them.
  const withFile = new FormData()
  for (const [k, v] of Object.entries(contact())) withFile.set(k, String(v))
  withFile.set('attachment', new File([new TextEncoder().encode('%PDF-1.4\nscope\n%%EOF')], 's.pdf'))
  const sub = await call('POST', `/p/${pid}/v1/forms/production/lead`, { anon: true, raw: withFile, headers: { 'x-forwarded-for': nextIp() } })
  const assetRef = (app.store.load(ds).get(sub.json.id)!.attachment as any).asset._ref
  assert.equal(app.content.viewFor(blog, 'raw').byId(assetRef), undefined)
  // TES-865: a scope that names `lead` still needs content:private-fields for its submissions.
  const noPii = scoped(['lead'])
  assert.equal(app.content.query(noPii, 'count(*[_type == "lead"])', {}, 'raw').result, 0)
  assert.throws(() => submissionType(app, noPii, 'lead'), (e: any) => e.code === 'form_submissions_forbidden' && /content:private-fields/.test(e.hint))
  // A scope that includes `lead` sees them (positive control).
  const sales = scoped(['lead'], ['content:private-fields'])
  assert.ok(app.content.query(sales, 'count(*[_type == "lead"])', {}, 'published').result as number >= 1)
  assert.ok(app.content.viewFor(sales, 'raw').byId(assetRef))
  assert.ok(listSubmissions(app, sales, 'lead', {}).total >= 1)
})

test('notifications go through the WS-B mailer when it delivers; erasures land in the audit log', async () => {
  const { installForms } = await import('../src/forms/wire.ts')
  const mailer = app.identity.mailer
  const prev = mailer.transport
  // A delivering transport (name ≠ log/memory) that records instead of sending.
  const mem = { name: 'smtp', sent: [] as unknown[], async send(m: unknown) { this.sent.push(m); return {} } }
  mailer.transport = mem
  installForms()
  try {
    const r = await submit('lead', contact({ email: 'mail@x.test', _formTitle: 'Hi\r\nBcc: evil@x.test' }))
    assert.equal(r.status, 201)
    await new Promise((res) => setTimeout(res, 20))
    const sent = (mem as any).sent as { to: string; subject: string; text: string }[]
    assert.equal(sent.length, 1)
    assert.equal(sent[0].to, 'sales@site.test')
    assert.ok(!/[\r\n]/.test(sent[0].subject), 'no header injection through the form title')
    assert.match(sent[0].text, /mail@x\.test/)
    await call('POST', `/p/${pid}/v1/forms/production/lead/submissions/delete`, { body: { ids: [r.json.id] } })
    const rows = app.admin.db.prepare("SELECT * FROM audit_log WHERE action = 'submissions.erased'").all() as any[]
    assert.ok(rows.length >= 1)
    assert.ok(!JSON.stringify(rows).includes('mail@x.test'), 'the audit log records counts, never submission data')
  } finally {
    mailer.transport = prev
    setFormNotifier(logNotifier)
  }
})

test('taxonomies (WS-H): public term trees do not count private referrers', async () => {
  const schema = (await call('GET', `/v1/projects/${pid}/schema`)).json
  const types = (schema.schema ?? schema).types
  types.push({ name: 'interest', type: 'document', title: 'Interest', taxonomy: {}, fields: [] })
  const pl = types.find((t: any) => t.name === 'plainLead')
  pl.fields.push({ name: 'interest', type: 'reference', to: [{ type: 'interest' }] })
  const saved = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types } } })
  assert.equal(saved.status, 200, JSON.stringify(saved.json))
  const w = await call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: [
    { actionType: 'sanity.action.document.create', publishedId: 'interest-web', attributes: { _type: 'interest', title: 'Web' } }, { actionType: 'sanity.action.document.publish', publishedId: 'interest-web' }] } })
  assert.equal(w.status, 200, JSON.stringify(w.json))
  assert.equal((await submit('plainLead', { email: 'tax@x.test', interest: 'interest-web' })).status, 201)
  const anon = await call('GET', `/p/${pid}/v1/taxonomies/production/interest?perspective=published`, { anon: true })
  assert.equal(anon.status, 200, JSON.stringify(anon.json))
  assert.ok(!JSON.stringify(anon.json).includes('"usage":1'), JSON.stringify(anon.json))
  const owner = await call('GET', `/p/${pid}/v1/taxonomies/production/interest?perspective=published`)
  assert.ok(JSON.stringify(owner.json).includes('"usage":1'), 'readers still see the usage')
})

test('data ops (WS-E): private files are in exports and snapshots, marked, restored privately and never served publicly', async () => {
  const { dataops } = await import('../src/dataops/service.ts')
  const { streamExport } = await import('../src/dataops/archive.ts')
  const { readTarToMap } = await import('../src/dataops/tar.ts')
  const fd = new FormData()
  for (const [k, v] of Object.entries(contact({ email: 'backup@x.test' }))) fd.set(k, String(v))
  fd.set('attachment', new File([new TextEncoder().encode('%PDF-1.4\nbackup me\n%%EOF')], 'b.pdf'))
  const sub = await call('POST', `/p/${pid}/v1/forms/production/lead`, { anon: true, raw: fd, headers: { 'x-forwarded-for': nextIp() } })
  assert.equal(sub.status, 201)
  const ds = app.dataset(app.project(pid), 'production')
  const assetId = (app.store.load(ds).get(sub.json.id)!.attachment as any).asset._ref as string
  const file = String(app.store.load(ds).get(assetId)!.path).replace('private/', '')
  const blob = join(dir, 'blobs', 'private', pid, file)
  // Snapshot + export carry the private blob, and the manifest marks private types.
  const ops = dataops(app)
  const snap = await ops.snapshots.create(pid, { datasets: ['production'] })
  const { source, cleanup } = await ops.snapshots.exportSource(pid, snap.id)
  const { stream, done } = streamExport(source)
  const parts: Buffer[] = []
  for await (const c of stream) parts.push(Buffer.from(c))
  const files = await readTarToMap((async function* () { yield Buffer.concat(parts) })())
  const manifest = await done
  cleanup()
  assert.ok(files.has(`assets/private/${file}`), 'private file is in the export')
  assert.ok(manifest.privateTypes?.includes('lead') && manifest.privateTypes.includes('secretNote'), 'export marks private types')
  // Lose it (erase), then restore the snapshot: the file comes back into the PRIVATE store.
  await call('POST', `/p/${pid}/v1/forms/production/lead/submissions/delete`, { body: { ids: [sub.json.id] } })
  assert.ok(!existsSync(blob))
  await ops.restore(pid, snap.id, { datasets: ['production'], ids: [sub.json.id, assetId], author: 'test' })
  assert.ok(existsSync(blob), 'restored under private/<pid>/')
  assert.ok(!existsSync(join(dir, 'blobs', pid, 'files', file)) && !existsSync(join(dir, 'blobs', pid, 'private', file)), 'nothing under a public key')
  const restored = app.store.load(ds).get(assetId)!
  assert.equal(restored.private, true)
  assert.equal(restored.url, null)
  assert.equal((await call('GET', `/files/${pid}/production/${file}`, { anon: true })).status, 404)
  assert.deepEqual((await query('*[_id == $id]', { id: sub.json.id })).json.result, [])
  const signed = new URL(signPrivateUrl(app.config, pid, file).url)
  assert.equal((await call('GET', `${signed.pathname}${signed.search}`, { anon: true })).status, 200)
})
