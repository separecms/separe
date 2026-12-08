// WS-A: plugin runtime (TES-070), Studio plugin assets (TES-071), schema-as-code helpers (TES-001).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { defineConfig, defineField, defineSchema, defineType, definePlugin, PLUGIN_API_VERSION } from '../sdk/schema.js'

const SDK = pathToFileURL(resolve(import.meta.dirname, '../sdk/schema.js')).href
const dir = mkdtempSync(join(tmpdir(), 'separe-plugins-'))
const pluginDir = join(dir, 'fixture')
mkdirSync(join(pluginDir, 'studio'), { recursive: true })
writeFileSync(join(pluginDir, 'studio', 'index.js'), 'export default { name: "fixture" }\n')
writeFileSync(join(dir, 'secret.txt'), 'not for you')

// A module plugin exercising every server extension point.
writeFileSync(join(pluginDir, 'index.mjs'), `
import { definePlugin } from ${JSON.stringify(SDK)}
export default (instanceOptions) => definePlugin({
  name: 'fixture', version: '1.2.3', title: 'Fixture', description: 'Test plugin',
  options: [
    { name: 'greeting', type: 'string', initialValue: 'hello', validation: { required: true } },
    { name: 'limit', type: 'number', validation: { min: 1, max: 10 } },
    { name: 'apiKey', type: 'string', options: { secret: true } },
  ],
  schemaTypes: [{ name: 'fixtureBadge', type: 'object', title: 'Badge', fields: [{ name: 'label', type: 'string' }] }],
  hooks: {
    async onPublish({ ctx, documents }) {
      ctx.store.set('published:' + documents[0]._id, documents.map((d) => d._id))
      ctx.store.set('publishes', (ctx.store.get('publishes') ?? 0) + 1)
      // A plugin's own writes do not re-trigger its hooks (no infinite loop): this publishes another document.
      if (documents.some((d) => d.title === 'echo')) ctx.content.mutate([{ createIfNotExists: { _id: 'echoed', _type: 'post', title: 'echoed' } }])
    },
  },
  validators: {
    maxWords(value, { ruleOptions }) {
      if (typeof value !== 'string') return true
      const n = value.trim().split(/\\s+/).length
      return n <= (ruleOptions.max ?? 3) || { message: 'Too many words (' + n + ')', level: 'warning' }
    },
  },
  routes(router, api) {
    router.get('/:pid/hello', (c) => {
      const ctx = api.context(c)
      return c.json({ greeting: ctx.options.greeting, apiKey: ctx.options.apiKey ?? null, actor: ctx.actor.kind, instance: ${'`'}\${instanceOptions?.tag ?? ''}${'`'} })
    })
    router.get('/:pid/store', (c) => c.json({ entries: api.context(c).store.list() }))
    router.get('/:pid/crash', () => { throw new Error('route exploded') })
    router.post('/:pid/webhook', (c) => c.json({ public: true, actor: api.context(c, { permission: null }).actor.kind }))
  },
  mcpTools: (tc) => [{
    name: 'fixture_echo', description: 'Echo back with the greeting', inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
    run: (args, ctx) => ({ echo: args.text, greeting: ctx.options.greeting }),
  }, { name: 'bad_name', description: 'rejected: no prefix', inputSchema: {}, run: () => 1 }],
  studio: { entry: new URL('./studio/index.js', import.meta.url) },
})
`)

const audit = definePlugin({
  name: 'audit', version: '0.1.0',
  hooks: {
    beforeWrite({ doc, reject, operation, previous }) {
      if (operation === 'delete' && previous?.locked) reject('Locked documents cannot be deleted')
      if (!doc) return
      if (doc.title === 'forbidden') reject('That title is not allowed', { field: 'title' })
      return { ...doc, stamped: true, _id: 'cannot-change-ids' }
    },
  },
})

const boom = definePlugin({
  name: 'boom', version: '0.0.1',
  hooks: {
    beforeWrite({ doc }) { if (doc?.title === 'boom') throw new Error('kaboom') },
    onPublish() { throw new Error('after kaboom') },
  },
  validators: { explode() { throw new Error('validator kaboom') } },
})

writeFileSync(join(dir, 'separe.config.mjs'), `
export default {
  projectId: 'x',
  plugins: [
    { use: './fixture/index.mjs', options: { tag: 'from-config' } },
    './does-not-exist.mjs',
  ],
}
`)

const app = new App(loadConfig({ dataDir: join(dir, 'data'), publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-123'
await app.plugins.loadFromConfig(join(dir, 'separe.config.mjs'))
await app.plugins.register([audit, { use: boom, enabled: false }])
const http = createHttpApp(app)
let cookie = ''
let csrf = ''

async function call(method: string, path: string, opts: { body?: unknown; token?: string; noAuth?: boolean } = {}) {
  const headers: Record<string, string> = {}
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (!opts.noAuth && cookie) { headers.cookie = cookie; headers['x-csrf-token'] = csrf }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json, headers: res.headers }
}
const act = (actions: unknown[], extra: Record<string, unknown> = {}) => call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions, ...extra } })
const quiet = async <T>(fn: () => Promise<T>) => {
  const orig = console.error
  console.error = () => {}
  try { return await fn() } finally { console.error = orig }
}

test.after(async () => { await app.plugins.dispose(); rmSync(dir, { recursive: true, force: true }) })

let pid = ''
/** 0.121 (DUP-9): plugin options in-process; over HTTP the settings pages are the one write path (test/plugin-settings.test.ts). */
const putOptions = (name: string, options: Record<string, unknown>): { status: number; json: any; text: string } => {
  let r: { status: number; json: any }
  try { r = { status: 200, json: { plugin: app.plugins.configure(pid, name, { options }) } } } catch (e: any) { r = { status: e.status ?? 500, json: e.toJSON?.() ?? { error: { message: String(e) } } } }
  return { ...r, text: JSON.stringify(r.json) }
}
let token = ''

test('schema helpers are identity functions with early shape errors', () => {
  const post = defineType({ name: 'post', type: 'document', fields: [defineField({ name: 'title', type: 'string', validation: { required: true } })] })
  assert.deepEqual(defineSchema([post]), { types: [post] })
  assert.deepEqual(defineType({ name: 'tag', type: 'object' }).fields, [])
  assert.throws(() => defineSchema([post, post]), /duplicate type "post"/)
  assert.throws(() => defineField({ name: 'x' } as any), /"type" is required/)
  assert.equal(defineConfig({ schema: [post] }).schema.types.length, 1)
  assert.equal(PLUGIN_API_VERSION, 2) // TES-517: plugin API 2 is the only version
  assert.throws(() => definePlugin({ name: 'ok', version: '1.0.0', apiVersion: 1 as any }), /apiVersion 1 is not supported/)
  // TES-517: the extension points nobody used are gone, and say so instead of being ignored.
  assert.throws(() => definePlugin({ name: 'ok', version: '1.0.0', hooks: { afterCommit() {} } } as any), /afterCommit/)
  assert.throws(() => definePlugin({ name: 'ok', version: '1.0.0', hooks: { onSchemaChange() {} } } as any), /onSchemaChange/)
  assert.throws(() => definePlugin({ name: 'ok', version: '1.0.0', translationProviders: [] } as any), /unknown key "translationProviders"/)
  assert.equal(definePlugin({ name: 'ok', version: '1.0.0' }).apiVersion, 2)
  assert.throws(() => definePlugin({ name: 'Bad Name', version: '1.0.0' }), /must match/)
  assert.throws(() => definePlugin({ name: 'ok', version: '1' }), /semver/)
  assert.throws(() => definePlugin({ name: 'ok', version: '1.0.0', apiVersion: 3 as any }), /apiVersion 3 is not supported/)
  assert.throws(() => definePlugin({ name: 'ok', version: '1.0.0', hooks: { onSave() {} } as any }), /unknown hook "onSave"/)
  assert.throws(() => definePlugin({ name: 'ok', version: '1.0.0', extra: 1 } as any), /unknown key "extra"/)
  assert.ok(Object.isFrozen(definePlugin({ name: 'ok', version: '1.0.0' })))
})

test('loads plugins from config, reports broken entries without crashing', async () => {
  assert.deepEqual([...app.plugins.plugins.keys()], ['fixture', 'audit', 'boom'])
  assert.equal(app.plugins.loadErrors.length, 1)
  assert.match(app.plugins.loadErrors[0].message, /Cannot import plugin/)
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-123', email: 'owner@test.dev', password: 'password1234', projectName: 'Site' } })
  csrf = s.json.csrfToken
  pid = s.json.project.id
  const inst = await call('GET', '/v1/instance/plugins')
  assert.equal(inst.status, 200)
  assert.equal(inst.json.plugins.length, 3)
  assert.equal(inst.json.loadErrors.length, 1)
  const list = await call('GET', `/v1/projects/${pid}/plugins`)
  const fixture = list.json.plugins.find((p: any) => p.name === 'fixture')
  assert.equal(fixture.enabled, true)
  assert.equal(fixture.version, '1.2.3')
  assert.deepEqual(fixture.options, { greeting: 'hello', tag: 'from-config' })
  assert.equal(fixture.studio.entry, '/admin/plugins/fixture/index.js')
  assert.deepEqual(fixture.provides.validators, ['fixture.maxWords'])
  assert.equal(list.json.plugins.find((p: any) => p.name === 'boom').enabled, false)
  const t = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: 'agent', permissions: ['content:read', 'content:write'] } })
  token = t.json.secret
})

test('schema: plugin types merge in, are never stored, and plugin rules are checked', async () => {
  const unknown = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string', validation: [{ plugin: 'nope.missing' }] }] },
  ] } } })
  assert.equal(unknown.status, 422)
  assert.match(unknown.json.error.details[0].message, /Unknown plugin validator "nope.missing"/)
  const ok = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', fields: [
      { name: 'title', type: 'string', validation: [{ plugin: 'fixture.maxWords', options: { max: 3 } }, { plugin: 'boom.explode' }] },
      { name: 'badge', type: 'fixtureBadge' },
      { name: 'locked', type: 'boolean' },
    ] },
  ] } } })
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  const read = await call('GET', `/v1/projects/${pid}/schema`)
  const badge = read.json.schema.types.find((t: any) => t.name === 'fixtureBadge')
  assert.equal(badge.plugin, 'fixture')
  assert.deepEqual(app.admin.schema(pid).definition.types.map((t) => t.name), ['post'])
  // Round-tripping the merged schema (what the Studio does) keeps plugin types out of storage.
  const round = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: read.json.schema.types.map((t: any) => t.name === 'post' ? { ...t, title: 'Post' } : t) } } })
  assert.equal(round.status, 200, JSON.stringify(round.json))
  assert.deepEqual(app.admin.schema(pid).definition.types.map((t) => t.name), ['post'])
  const edit = await call('PUT', `/v1/projects/${pid}/schema/types/fixtureBadge`, { body: { definition: { name: 'fixtureBadge', type: 'object', fields: [{ name: 'x', type: 'string' }] } } })
  assert.equal(edit.status, 409)
  assert.equal(edit.json.error.code, 'plugin_type')
})

test('beforeWrite modifies documents, keeps system fields, and rejects cleanly', async () => {
  const r = await act([{ actionType: 'sanity.action.document.create', publishedId: 'p1', attributes: { _type: 'post', title: 'Hello' } }])
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const doc = app.store.load(app.dataset(app.project(pid))).get('drafts.p1')!
  assert.equal(doc.stamped, true)
  assert.equal(doc._id, 'drafts.p1')
  const no = await act([{ actionType: 'sanity.action.document.create', attributes: { _type: 'post', title: 'forbidden' } }])
  assert.equal(no.status, 422)
  assert.equal(no.json.error.code, 'plugin_rejected')
  assert.match(no.json.error.message, /^audit: That title is not allowed/)
  assert.equal(no.json.error.details.plugin, 'audit')
  // Dry runs see the hook result too.
  const dry = await act([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { title: 'Changed' } } }], { dryRun: true })
  assert.equal(dry.json.documents[0].stamped, true)
})

test('plugin validators produce issues; a throwing validator only warns', async () => {
  const r = await act([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { title: 'one two three four five' } } }])
  const v = r.json.validation[0]
  assert.ok(v.warnings.some((w: any) => w.code === 'plugin' && w.message === 'Too many words (5)' && w.path === 'title'))
  // boom is disabled for the project → its rule is skipped with a warning.
  assert.ok(v.warnings.some((w: any) => w.code === 'plugin_unavailable' && /disabled in this project/.test(w.message)))
  assert.equal(v.valid, true)
})

test('a throwing hook is isolated and reported with the plugin name', async () => {
  const en = await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { boom: true } } })
  assert.equal(en.status, 200)
  const bad = await quiet(() => act([{ actionType: 'sanity.action.document.create', attributes: { _type: 'post', title: 'boom' } }]))
  assert.equal(bad.status, 500)
  assert.equal(bad.json.error.code, 'plugin_error')
  assert.match(bad.json.error.message, /Plugin "boom" failed in beforeWrite: kaboom/)
  // The server keeps working, failing onPublish hooks never reach the writer.
  const good = await quiet(async () => { const x = await act([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { title: 'Fine' } } }, { actionType: 'sanity.action.document.publish', publishedId: 'p1' }]); await app.plugins.idle(); return x })
  assert.equal(good.status, 200)
  const vr = good.json.validation[0]
  assert.ok(vr.warnings.some((w: any) => w.code === 'plugin_error' && /validator kaboom/.test(w.message)))
  const list = await call('GET', `/v1/projects/${pid}/plugins/boom`)
  const where = list.json.plugin.health.errors.map((e: any) => e.where)
  assert.ok(where.includes('beforeWrite') && where.includes('onPublish') && where.includes('validator explode'), where.join())
  await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { boom: false } } })
})

test('onPublish runs after commit; own writes do not loop', async () => {
  const before = (app.plugins.data.get(pid, 'fixture', 'publishes') as number) ?? 0
  const r = await act([{ actionType: 'sanity.action.document.create', publishedId: 'p2', attributes: { _type: 'post', title: 'echo' } }, { actionType: 'sanity.action.document.publish', publishedId: 'p2' }])
  assert.equal(r.status, 200, JSON.stringify(r.json))
  await app.plugins.idle()
  assert.deepEqual(app.plugins.data.get(pid, 'fixture', 'published:p2'), ['p2'])
  assert.equal(app.plugins.data.get(pid, 'fixture', 'publishes'), before + 1, 'the echoed document is the plugin\'s own publish')
  assert.ok(app.store.load(app.dataset(app.project(pid))).get('echoed'))
  // beforeWrite can veto deletes
  await act([{ actionType: 'sanity.action.document.edit', publishedId: 'p2', patch: { set: { locked: true } } }, { actionType: 'sanity.action.document.publish', publishedId: 'p2' }])
  const del = await act([{ actionType: 'sanity.action.document.delete', publishedId: 'p2' }])
  assert.equal(del.status, 422)
  assert.match(del.json.error.message, /Locked documents/)
})

test('plugin routes: context, options, permissions, enablement, error isolation', async () => {
  const hello = await call('GET', `/plugins/fixture/${pid}/hello`, { token })
  assert.equal(hello.status, 200)
  assert.deepEqual(hello.json, { greeting: 'hello', apiKey: null, actor: 'token', instance: 'from-config' })
  assert.equal((await call('GET', `/plugins/fixture/${pid}/hello`, { noAuth: true })).status, 401)
  assert.deepEqual((await call('POST', `/plugins/fixture/${pid}/webhook`, { noAuth: true })).json, { public: true, actor: 'anonymous' })
  const crash = await quiet(() => call('GET', `/plugins/fixture/${pid}/crash`, { token }))
  assert.equal(crash.status, 500)
  assert.match(crash.json.error.message, /Plugin "fixture" failed in route: route exploded/)
  assert.equal((await call('GET', '/plugins/unknown/x')).status, 404)
  assert.equal((await call('GET', '/plugins/fixture/nope', { token })).status, 404)
})

test('per-project options: validation, secrets masked and preserved', async () => {
  const bad = await putOptions('fixture', { limit: 50 })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.code, 'invalid_options')
  assert.equal(bad.json.error.details[0].path, 'limit')
  const ok = await putOptions('fixture', { greeting: 'ahoj', limit: 5, apiKey: 's3cret' })
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  assert.equal(ok.json.plugin.options.apiKey, '••••••')
  assert.deepEqual(ok.json.plugin.secrets, { apiKey: { set: true } })
  assert.equal(JSON.stringify(app.project(pid).settings).includes('s3cret'), false)
  // Sending the mask back keeps the secret.
  await putOptions('fixture', { ...ok.json.plugin.options })
  assert.equal((await call('GET', `/plugins/fixture/${pid}/hello`, { token })).json.apiKey, 's3cret')
  // Viewers/tokens without admin cannot change plugins.
  assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { token, body: { plugins: { fixture: false } } })).status, 403)
})

test('TES-321: options on PUT …/plugins/:name are validated; TES-677: PATCH /v1/projects/:pid refuses settings.plugins', async () => {
  const bad = await putOptions('fixture', { limit: 50 })
  assert.equal(bad.status, 422, JSON.stringify(bad.json))
  assert.equal(bad.json.error.code, 'invalid_options')
  assert.notEqual(app.project(pid).settings.plugins?.fixture?.options?.limit, 50, 'nothing was stored')
  const refused = await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { plugins: { fixture: { options: { limit: 3 } } } } } })
  assert.deepEqual([refused.status, refused.json.error.code], [400, 'bad_request'])
  assert.match(refused.json.error.hint, /update_plugin_settings/)
  const ok = await putOptions('fixture', { greeting: 'hej', limit: 3, unknownKey: 'x' })
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  assert.equal(app.project(pid).settings.plugins?.fixture?.options?.limit, 3)
  assert.equal((app.project(pid).settings.plugins?.fixture?.options as Record<string, unknown>).unknownKey, undefined, 'unknown keys are dropped')
  assert.equal((await call('GET', `/plugins/fixture/${pid}/hello`, { token })).json.apiKey, 's3cret', 'the secret is kept')
  await putOptions('fixture', { greeting: 'ahoj', limit: 5 }) // the next tests expect these
})

test('MCP: plugin tools are listed and callable; badly named tools are refused', async () => {
  const rpc = (method: string, params: unknown = {}) => call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method, params } })
  const names = (await quiet(() => rpc('tools/list'))).json.result.tools.map((t: any) => t.name)
  assert.ok(names.includes('fixture_echo'))
  assert.ok(!names.includes('bad_name'))
  const echo = (await rpc('tools/list')).json.result.tools.find((t: any) => t.name === 'fixture_echo')
  assert.equal(echo.title, 'Echo')
  assert.deepEqual(echo.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false })
  const r = await rpc('tools/call', { name: 'fixture_echo', arguments: { text: 'hi' } })
  assert.deepEqual(r.json.result.structuredContent, { echo: 'hi', greeting: 'ahoj' })
})

test('Studio assets are served from the plugin folder only', async () => {
  const js = await call('GET', '/admin/plugins/fixture/index.js', { noAuth: true })
  assert.equal(js.status, 200)
  assert.match(js.headers.get('content-type')!, /javascript/)
  assert.equal((await call('GET', '/admin/plugins/fixture/..%2f..%2fsecret.txt', { noAuth: true })).status, 404)
  assert.equal((await call('GET', '/admin/plugins/audit/index.js', { noAuth: true })).status, 404)
})

test('disabling a plugin whose types are in use needs force', async () => {
  const no = await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { fixture: false } } })
  assert.equal(no.status, 409)
  assert.equal(no.json.error.code, 'plugin_types_in_use')
  const yes = await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { fixture: false }, force: true } })
  assert.equal(yes.status, 200)
  const schema = await call('GET', `/v1/projects/${pid}/schema`)
  assert.ok(!schema.json.schema.types.some((t: any) => t.name === 'fixtureBadge'))
  assert.equal((await call('GET', `/plugins/fixture/${pid}/hello`, { token })).json.error.code, 'plugin_disabled')
  const names = (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json.result.tools.map((t: any) => t.name)
  assert.ok(!names.includes('fixture_echo'))
  await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { fixture: true } } })
})
