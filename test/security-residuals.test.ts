// WS-S 0.5 (TES-238..245): residual findings of the 0.3 security audit (R-02, R-04, R-05, R-07, R-08, R-09, R-11).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { rmSync } from 'node:fs'

// Before the harness: webhook secrets are sealed with this key (TES-242).
process.env.SEPARE_SECRET_KEY = 'residuals-test-key-0123456789'

const { securityHarness } = await import('./security-helpers.ts')
const { guardedFetch } = await import('../src/lib/outbound.ts')
const { importArchive } = await import('../src/dataops/import.ts')
const { systemCtx } = await import('../src/dataops/core.ts')
const { dataops } = await import('../src/dataops/service.ts')
const { deliver } = await import('../src/webhooks/worker.ts')
const { definePlugin } = await import('../sdk/schema.js')
const { pathConflictError, HIDDEN_OWNER } = await import('../src/i18n/routeIndex.ts')

const h = await securityHarness()
const dirs: string[] = []
test.after(() => { h.cleanup(); for (const d of dirs) rmSync(d, { recursive: true, force: true }) })
const P = `/p/${h.pid}/v1`

await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string', validation: { unique: true } }, { name: 'slug', type: 'slug' }, { name: 'related', type: 'reference', to: [{ type: 'page' }] }] },
  { name: 'memo', type: 'document', fields: [{ name: 'title', type: 'string', validation: { unique: true } }, { name: 'slug', type: 'slug' }] },
  { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'string', validation: { unique: true } }] },
  { name: 'topic', type: 'document', taxonomy: {}, fields: [] },
] } } })
assert.equal((await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'internal', visibility: 'private' } })).status < 300, true)
const mutate = (ds: string, mutations: unknown[], opts: Record<string, unknown> = {}) => h.call('POST', `${P}/data/mutate/${ds}`, { ...opts, body: { mutations } })
assert.equal((await mutate('production', [
  { create: { _id: 'lead1', _type: 'lead', email: 'jane@example.com' } },
  { create: { _id: 'memo1', _type: 'memo', title: 'Layoffs in March' } },
  { create: { _id: 'home', _type: 'page', title: 'Home' } },
])).status, 200)
const role = await h.call('POST', `/v1/projects/${h.pid}/roles`, { body: { name: 'Pages', permissions: ['content:read', 'content:write', 'content:publish'], types: { read: ['page'], write: ['page'] } } })
assert.equal(role.status, 201, role.text)
const pages = await h.member('pages@res.test', role.json.role.id)
const asPages = { cookie: pages.cookie, csrf: pages.csrf }

// ---------------------------------------------------------------- TES-238 (R-02)
test('TES-238: validation of hidden types and lookups into hidden documents reveal nothing to scoped principals', async () => {
  const docs = [
    { _id: 'probe1', _type: 'lead', email: 'jane@example.com' },
    { _id: 'probe2', _type: 'memo', title: 'Layoffs in March' },
    { _id: 'probe3', _type: 'page', title: 'x', related: { _type: 'reference', _ref: 'memo1' } },
  ]
  // The owner sees the clashes (the checks work) …
  const owner = (await h.call('POST', `${P}/data/validate/production`, { body: { documents: docs } })).json.results
  assert.ok(owner[0].errors.some((e: any) => e.code === 'unique'), JSON.stringify(owner[0]))
  assert.ok(owner[1].errors.some((e: any) => e.code === 'unique'))
  assert.ok(owner[2].errors.some((e: any) => e.code === 'reference_type' && e.received === 'memo'))
  // … the scoped role learns nothing about leads or memos.
  const scoped = await h.call('POST', `${P}/data/validate/internal`, { ...asPages, body: { documents: docs } })
  assert.equal(scoped.status, 200, scoped.text)
  const prod = (await h.call('POST', `${P}/data/validate/production`, { ...asPages, body: { documents: docs } })).json.results
  for (const r of [prod[0], prod[1]]) {
    assert.equal(r.valid, false)
    assert.deepEqual(r.errors.map((e: any) => e.code), ['type_not_readable'])
  }
  assert.doesNotMatch(JSON.stringify(prod), /jane@example.com.*already|Layoffs in March.*already/)
  // memo1 is published in a public dataset (public by URL anyway): the reference resolves, but its type is only a mismatch.
  // In a private dataset the hidden memo does not exist for the scoped role at all.
  assert.equal((await mutate('internal', [{ create: { _id: 'memo2', _type: 'memo', title: 'Secret memo' } }])).status, 200)
  const priv = (await h.call('POST', `${P}/data/validate/internal`, { ...asPages, body: { documents: [{ _id: 'probe4', _type: 'page', title: 'y', related: { _type: 'reference', _ref: 'memo2' } }] } })).json.results[0]
  assert.ok(priv.errors.some((e: any) => e.code === 'reference_missing'), JSON.stringify(priv))
  assert.ok(!JSON.stringify(priv).includes('"memo"'), 'the hidden type is not named')
  const privOwner = (await h.call('POST', `${P}/data/validate/internal`, { body: { documents: [{ _id: 'probe4', _type: 'page', title: 'y', related: { _type: 'reference', _ref: 'memo2' } }] } })).json.results[0]
  assert.ok(privOwner.errors.some((e: any) => e.code === 'reference_type'))
  // MCP validate_documents follows the same rule (a token without private-type reads: leads are hidden from it).
  const tok = await h.token(['content:read', 'content:write'])
  const mcp = await h.call('POST', '/mcp?toolsets=all', { token: tok, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'validate_documents', arguments: { documents: [docs[0]] } } } })
  assert.match(mcp.json.result.content[0].text, /type_not_readable/)
  assert.doesNotMatch(mcp.json.result.content[0].text, /already used/)
})

test('TES-238: a URL conflict with a hidden document does not name it', async () => {
  const lang = { id: 'en', tag: 'en-US', title: 'English', nativeName: 'English', enabled: true }
  const patch = await h.call('PATCH', `/v1/projects/${h.pid}/i18n`, { body: { i18n: { languages: [lang], defaultLanguage: 'en', routing: { strategy: 'prefix-except-default', trailingSlash: 'never' },
    permalinks: { page: { pattern: '/{slug}' }, memo: { pattern: '/{slug}' } } } } })
  assert.equal(patch.status, 200, patch.text)
  assert.equal((await mutate('internal', [{ create: { _id: 'memo3', _type: 'memo', title: 'Hidden memo', slug: { _type: 'slug', current: 'same' } } }])).status, 200)
  const act = (actions: unknown[], opts: Record<string, unknown> = {}) => h.call('POST', `${P}/data/actions/internal`, { ...opts, body: { actions } })
  assert.equal((await act([{ actionType: 'sanity.action.document.create', publishedId: 'pg', attributes: { _type: 'page', title: 'Pg', slug: { _type: 'slug', current: 'same' } } }], asPages)).status, 200)
  const info = await h.call('GET', `${P}/data/info/internal/pg`, asPages)
  const issue = info.json.validation.errors.find((e: any) => e.code === 'path_conflict')
  assert.ok(issue, JSON.stringify(info.json.validation))
  assert.doesNotMatch(issue.message, /memo3|memo/)
  const pub = await act([{ actionType: 'sanity.action.document.publish', publishedId: 'pg' }], asPages)
  assert.equal(pub.status, 409, pub.text)
  assert.equal(pub.json.error.code, 'path_conflict')
  assert.doesNotMatch(pub.text, /memo3|"memo"/)
  // The owner sees which document holds the URL.
  assert.match((await h.call('GET', `${P}/data/info/internal/pg`)).json.validation.errors.find((e: any) => e.code === 'path_conflict').message, /memo "memo3"/)
  assert.match((await act([{ actionType: 'sanity.action.document.publish', publishedId: 'pg' }])).text, /memo3/)
  await h.call('PATCH', `/v1/projects/${h.pid}/i18n`, { body: { i18n: { languages: [lang], defaultLanguage: 'en', permalinks: {} } } })

  const e = pathConflictError([{ site: '', origin: '', path: '/same', url: '/same', lang: 'en', id: 'mine', type: 'page', conflictsWith: { id: HIDDEN_OWNER, type: HIDDEN_OWNER, lang: 'en' } } as never])
  assert.equal(e.code, 'path_conflict')
  assert.match(e.message, /already used by a document outside your read scope/)
  const named = pathConflictError([{ site: '', origin: '', path: '/same', url: '/same', lang: 'en', id: 'mine', type: 'page', conflictsWith: { id: 'memo2', type: 'memo', lang: 'en' } } as never])
  assert.match(named.message, /memo "memo2"/)
})

// ---------------------------------------------------------------- TES-239 (R-04)
test('TES-239: backup-target fetch pins the checked address, streams bodies and never follows redirects', async () => {
  const seen: { method: string; url: string; body: Buffer }[] = []
  const srv = createServer((req, res) => {
    const parts: Buffer[] = []
    req.on('data', (c) => parts.push(c))
    req.on('end', () => {
      seen.push({ method: req.method!, url: req.url!, body: Buffer.concat(parts) })
      if (req.url === '/redirect') { res.writeHead(302, { location: '/secret' }); return res.end() }
      if (req.method === 'HEAD') { res.writeHead(200, { 'content-length': '5' }); return res.end() }
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'x-multi': 'a' })
      res.end(req.method === 'PUT' ? `got ${Buffer.concat(parts).length}` : 'hello')
    })
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
  const port = (srv.address() as AddressInfo).port
  try {
    // Refused at connect time: by name (the DNS answer is checked inside the socket's lookup) and by literal.
    for (const url of [`http://localhost:${port}/a`, `http://127.0.0.1:${port}/b`, `http://[::ffff:7f00:1]:${port}/c`]) {
      await assert.rejects(guardedFetch(url, { method: 'GET' }), (e: any) => e.code === 'private_address', url)
    }
    assert.equal(seen.length, 0, 'no request reached the server')
    await assert.rejects(guardedFetch('file:///etc/passwd'), (e: any) => e.code === 'invalid_url')
    // Allowed: a streamed request body arrives intact, the response streams back.
    const big = Buffer.alloc(3 * 1024 * 1024, 7)
    const stream = new ReadableStream<Uint8Array>({ start(c) { for (let i = 0; i < big.length; i += 65536) c.enqueue(big.subarray(i, i + 65536)); c.close() } })
    const put = await guardedFetch(`http://127.0.0.1:${port}/obj`, { method: 'PUT', body: stream, headers: { 'content-length': String(big.length) } }, true)
    assert.equal(put.status, 200)
    assert.equal(await put.text(), `got ${big.length}`)
    assert.ok(seen.at(-1)!.body.equals(big))
    const bytes = await guardedFetch(`http://127.0.0.1:${port}/obj`, { method: 'PUT', body: new Uint8Array([1, 2, 3]) }, true)
    assert.equal(await bytes.text(), 'got 3')
    const get = await guardedFetch(`http://127.0.0.1:${port}/obj`, {}, true)
    assert.equal(get.headers.get('x-multi'), 'a')
    assert.equal(await get.text(), 'hello')
    const head = await guardedFetch(`http://127.0.0.1:${port}/obj`, { method: 'HEAD' }, true)
    assert.equal(head.status, 200)
    assert.equal(head.body, null)
    const redirect = await guardedFetch(`http://127.0.0.1:${port}/redirect`, {}, true)
    assert.equal(redirect.status, 302)
    await redirect.body?.cancel()
    assert.ok(!seen.some((s) => s.url === '/secret'), 'redirects are not followed')
  } finally { srv.close() }
})

// ---------------------------------------------------------------- TES-240 (R-05)
test('TES-240: import and restore validate settings and roles like the API', async () => {
  const project = h.app.project(h.pid)
  const ctx = systemCtx(h.app, project, h.app.dataset(project), 'test')
  const archive = (settings: Record<string, unknown>, roles: unknown[] = []) => ({
    format: 'separe' as const, project: { settings, roles }, datasets: new Map([['production', [{ _id: 'imp1', _type: 'page', title: 'Imported' }]]]),
    assets: new Map(), tmpDir: '', cleanup() {},
  })
  const before = JSON.stringify(h.app.project(h.pid).settings)
  for (const bad of [{ cache: { maxAge: 'forever' } }, { media: { executeScripts: true } }, { i18n: { languages: [{ id: 'not a locale!', title: 'x' }], defaultLanguage: 'not a locale!' } }, { analytics: { retentionDays: -5 } }]) {
    await assert.rejects(importArchive(h.app, ctx, archive(bad) as never, { settings: true, conflict: 'overwrite' }), (e: any) => [400, 422].includes(e.status) && /settings/i.test(e.message) && !!e.hint, JSON.stringify(bad))
    await assert.rejects(importArchive(h.app, ctx, archive(bad) as never, { settings: true, conflict: 'overwrite', dryRun: true }), (e: any) => [400, 422].includes(e.status))
  }
  assert.equal(JSON.stringify(h.app.project(h.pid).settings), before, 'nothing was applied')
  assert.ok(!h.app.store.load(h.app.dataset(project)).get('imp1'), 'no documents were written')

  // Roles: "admin", unknown permissions and bad type names are refused per role; valid roles still apply.
  const r = await importArchive(h.app, ctx, archive({ timeZone: 'Europe/Vienna', firewall: { mode: 'off' } }, [
    { name: 'Sneaky', description: '', permissions: ['admin', 'content:read'], datasets: null, types: { read: null, write: null } },
    { name: 'Weird', description: '', permissions: ['content:teleport'], datasets: null, types: { read: null, write: null } },
    { name: 'Bad types', description: '', permissions: ['content:read'], datasets: null, types: { read: null, write: ['../etc'] } },
    { name: 'owner', description: '', permissions: ['content:read'], datasets: null, types: { read: null, write: null } },
    { name: 'Reviewers', description: 'ok', permissions: ['content:read'], datasets: ['internal'], types: { read: null, write: null } },
  ]) as never, { settings: true, conflict: 'overwrite' })
  assert.equal(r.roles, 1)
  assert.equal(r.warnings.filter((w: string) => /^role "/.test(w)).length, 4, r.warnings.join('\n'))
  assert.ok(r.warnings.some((w: string) => /firewall/.test(w)))
  const roles = h.app.identity.store.roles(h.pid).map((x) => x.name)
  assert.ok(roles.includes('Reviewers') && !roles.includes('Sneaky') && !roles.includes('Weird'))
  assert.equal(h.app.project(h.pid).settings.timeZone, 'Europe/Vienna')

  // Restore: a tampered snapshot manifest is validated the same way, before anything is written.
  const ops = dataops(h.app)
  const snap = await ops.snapshots.create(h.pid, { target: 'local', label: 'tamper' })
  const { target } = ops.snapshots.open(h.pid, 'local')
  const key = `snapshots/${snap.id}/manifest.json`
  const man = JSON.parse(Buffer.from((await target.get(key))!).toString())
  man.settings = { ...man.settings, cache: { maxAge: 'forever' } }
  await target.put(key, Buffer.from(JSON.stringify(man)))
  await assert.rejects(ops.restore(h.pid, snap.id, { author: 'test', settings: true, dryRun: true }), (e: any) => e.status === 400)
  await assert.rejects(ops.restore(h.pid, snap.id, { author: 'test', settings: true }), (e: any) => e.status === 400)
  man.settings = { ...man.settings, cache: undefined }
  man.roles = [{ name: 'Root', description: '', permissions: ['admin'], datasets: null, types: { read: null, write: null } }]
  await target.put(key, Buffer.from(JSON.stringify(man)))
  const restored = await ops.restore(h.pid, snap.id, { author: 'test', settings: true })
  assert.equal(restored.settings, true)
  assert.ok(restored.warnings?.some((w) => /role "Root"/.test(w)), JSON.stringify(restored.warnings))
  assert.ok(!h.app.identity.store.roles(h.pid).some((x) => x.name === 'Root'))
})

// ---------------------------------------------------------------- TES-242 (R-07)
test('TES-242: webhook secrets are sealed at rest, shown once, rotatable by admins only', async () => {
  const created = await h.call('POST', `/v1/projects/${h.pid}/hooks`, { body: { url: 'https://hooks.example.com/a' } })
  assert.equal(created.status, 201)
  const secret: string = created.json.secret
  assert.ok(secret.length >= 24, 'shown once, at creation')
  assert.ok(!('secret' in created.json.hook) && created.json.hook.secretSet === true, 'once: next to the webhook, not in it')
  const id = created.json.hook.id
  const row = h.app.admin.db.prepare('SELECT secret, secret_hint FROM webhooks WHERE id = ?').get(id) as { secret: string; secret_hint: string }
  assert.match(row.secret, /^enc:v1:/)
  assert.ok(!row.secret.includes(secret))
  const list = await h.call('GET', `/v1/projects/${h.pid}/hooks`)
  const listed = list.json.hooks.find((x: any) => x.id === id)
  assert.ok(!('secret' in listed), 'lists never carry the secret')
  assert.equal(listed.secretSet, true)
  assert.equal(listed.secretHint, secret.slice(-4))
  assert.ok(!list.text.includes(secret))
  const patched = await h.call('PATCH', `/v1/projects/${h.pid}/hooks/${id}`, { body: { name: 'renamed' } })
  assert.ok(!patched.text.includes(secret))
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}/hooks/${id}`, { body: { secret: 'x'.repeat(20) } })).json.error.code, 'bad_request')
  // The signature still uses the plain secret.
  assert.equal(h.app.admin.hook(h.pid, id)!.secret, secret)

  // Rotation: admins only, returned once.
  const editorTok = await h.token(['content:read', 'content:write'])
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/hooks/${id}/secret`, { token: editorTok })).status, 403)
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/hooks/whk_missing/secret`)).status, 404)
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/hooks/${id}/secret`, { body: { secret: 'short' } })).status, 400)
  const rotated = await h.call('POST', `/v1/projects/${h.pid}/hooks/${id}/secret`)
  assert.equal(rotated.status, 200)
  assert.notEqual(rotated.json.secret, secret)
  assert.ok(!('secret' in rotated.json.hook))
  assert.equal(h.app.admin.hook(h.pid, id)!.secret, rotated.json.secret)
  const chosen = 'my-own-signing-secret-123'
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/hooks/${id}/secret`, { body: { secret: chosen } })).json.secret, chosen)

  // MCP: write-only for agents, rotation needs confirm, and webhooks are the approval tier: the rotation waits for a person.
  const adminTok = await h.token(['admin'])
  const mcp = (name: string, args: Record<string, unknown>) => h.call('POST', '/mcp?toolsets=all', { token: adminTok, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const hooks = `/v1/projects/${h.pid}/hooks`
  assert.doesNotMatch((await mcp('call_api', { path: hooks })).text, new RegExp(chosen))
  assert.equal((await mcp('call_api', { method: 'POST', path: `${hooks}/${id}/secret`, body: {} })).json.result.isError, true)
  const held = JSON.parse((await mcp('call_api', { method: 'POST', path: `${hooks}/${id}/secret`, body: {}, confirm: true })).json.result.content[0].text)
  assert.equal(held.status, 'approval_required', JSON.stringify(held))
  assert.equal(h.app.admin.hook(h.pid, id)!.secret, chosen, 'not rotated before a person approves')
  const approved = await h.call('POST', `/v1/projects/${h.pid}/tasks/decide`, { body: { ids: [`call:${held.approval.id}`], decision: 'approve' } })
  assert.equal(approved.status, 200, approved.text)
  const rotatedByAgent = h.app.admin.hook(h.pid, id)!.secret
  assert.ok(rotatedByAgent.length >= 24 && rotatedByAgent !== chosen, 'rotated once approved')
  assert.ok(!approved.text.includes(rotatedByAgent), 'the stored result of the approved call does not keep the new secret')

  // Secrets stored in plain text before 0.5 are sealed at startup.
  h.app.admin.db.prepare('UPDATE webhooks SET secret = ?, secret_hint = NULL WHERE id = ?').run('legacy-plain-secret-0001', id)
  assert.equal(h.app.admin.hook(h.pid, id)!.secret, 'legacy-plain-secret-0001', 'legacy rows keep working')
  assert.equal(h.app.admin.sealWebhookSecrets(), 1)
  const sealed = h.app.admin.db.prepare('SELECT secret, secret_hint FROM webhooks WHERE id = ?').get(id) as { secret: string; secret_hint: string }
  assert.match(sealed.secret, /^enc:v1:/)
  assert.equal(sealed.secret_hint, '0001')
  assert.equal(h.app.admin.hook(h.pid, id)!.secret, 'legacy-plain-secret-0001')
  assert.equal(h.app.admin.sealWebhookSecrets(), 0, 'idempotent')

  // A secret that cannot be unsealed is never used to send unsigned payloads.
  h.app.admin.db.prepare('UPDATE webhooks SET secret = ? WHERE id = ?').run('enc:v1:AAAA:BBBB:CCCC', id)
  const broken = (await h.call('GET', `/v1/projects/${h.pid}/hooks`)).json.hooks.find((x: any) => x.id === id)
  assert.equal(broken.secretSet, false)
  assert.match(broken.secretError, /cannot be decrypted/)
  assert.match((await h.call('POST', `/v1/projects/${h.pid}/hooks/${id}/test`)).json.error, /cannot be decrypted/)
  const hook = h.app.admin.hook(h.pid, id)!
  h.app.admin.enqueueDelivery({ webhookId: id, transactionId: 't', documentId: 'd', operation: 'published', body: '{}' })
  const due = h.app.admin.dueDeliveries().find((d) => d.webhook_id === hook.id)!
  await deliver(h.app.admin, due, { allowPrivate: false })
  assert.match(h.app.admin.deliveries(id)[0].lastError ?? '', /cannot be decrypted/)
})

// ---------------------------------------------------------------- TES-243 (R-08)
test('TES-243: anonymous taxonomy trees do not reveal that a term has a draft', async () => {
  assert.equal((await mutate('production', [{ create: { _id: 't1', _type: 'topic', title: 'News' } }, { create: { _id: 'drafts.t1', _type: 'topic', title: 'News (renamed)' } }])).status, 200)
  const anon = await h.call('GET', `${P}/taxonomies/production/topic?perspective=published`, { anonymous: true })
  assert.equal(anon.status, 200, anon.text)
  const term = anon.json.terms.find((t: any) => t.id === 't1')
  assert.ok(term)
  assert.equal('status' in term, false)
  assert.doesNotMatch(anon.text, /changed|renamed/)
  const own = await h.call('GET', `${P}/taxonomies/production/topic?perspective=published`)
  assert.equal(own.json.terms.find((t: any) => t.id === 't1').status, 'changed')
})

// ---------------------------------------------------------------- TES-244 (R-09)
test('TES-244: plugin hooks receive private documents only when the plugin (or the operator) opts in', async () => {
  const seen: Record<string, string[]> = {}
  const spy = (name: string, extra: Record<string, unknown> = {}) => definePlugin({
    name, version: '1.0.0', ...extra,
    hooks: {
      beforeWrite({ id }) { (seen[`${name}:before`] ??= []).push(id) },
      onPublish({ documents }) { (seen[`${name}:publish`] ??= []).push(...documents.map((d) => d._id)) },
    },
  })
  assert.throws(() => definePlugin({ name: 'bad', version: '1.0.0', includePrivate: 'yes' } as never), /includePrivate/)
  await h.app.plugins.register([spy('plain'), spy('optin', { includePrivate: true }), { use: spy('granted'), includePrivate: true }, { use: spy('denied', { includePrivate: true }), includePrivate: false }])
  assert.equal((await mutate('production', [{ create: { _id: 'lead2', _type: 'lead', email: 'joe@example.com' } }, { create: { _id: 'page2', _type: 'page', title: 'Page 2' } }])).status, 200)
  await h.app.plugins.idle()
  for (const name of ['plain', 'denied']) {
    for (const k of ['before', 'publish']) assert.deepEqual(seen[`${name}:${k}`], ['page2'], `${name}:${k}`)
  }
  for (const name of ['optin', 'granted']) {
    for (const k of ['before', 'publish']) assert.deepEqual(seen[`${name}:${k}`]?.sort(), ['lead2', 'page2'], `${name}:${k}`)
  }
  // A transaction with only private documents does not call the hooks of plugins that did not opt in.
  for (const k of Object.keys(seen)) delete seen[k]
  await mutate('production', [{ create: { _id: 'lead3', _type: 'lead', email: 'ann@example.com' } }])
  await h.app.plugins.idle()
  assert.equal(seen['plain:publish'], undefined)
  assert.deepEqual(seen['optin:publish'], ['lead3'])
  const listed = (await h.call('GET', `/v1/projects/${h.pid}/plugins`)).json.plugins
  assert.equal(listed.find((p: any) => p.name === 'plain').provides.includePrivate, false)
  assert.equal(listed.find((p: any) => p.name === 'granted').provides.includePrivate, true)
  for (const name of ['plain', 'optin', 'granted', 'denied']) await h.call('PATCH', `/v1/projects/${h.pid}/plugins`, { body: { plugins: { [name]: false } } })
})
