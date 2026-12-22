// TES-327: plugin-to-plugin calls (ctx.plugins.call). A plugin runs another plugin's route in-process as the caller,
// only for the plugins it declares in `calls`; the target's permission checks apply with the caller's access, calls
// stay in the caller's project, disabled targets and loops are refused with a code and a hint.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import type { Permission } from '../src/store/types.ts'
import { checkManifest } from '../src/plugins/manifest.ts'
import { definePlugin, PluginError } from '../sdk/schema.js'

const dir = mkdtempSync(join(tmpdir(), 'separe-plugin-calls-'))
const quiet = async <T>(fn: () => Promise<T> | T) => { const e = console.error; console.error = () => {}; try { return await fn() } finally { console.error = e } }

const target = definePlugin({
  name: 'target', version: '1.0.0',
  routes(router: any, api: any) {
    // Public for anonymous readers of a public dataset, like a website route.
    router.get('/:pid/public', (c: any) => {
      const ctx = api.context(c, { permission: null })
      return c.json({ actor: ctx.actor.kind, dataset: ctx.dataset?.name, q: c.req.query('q') ?? null, canWrite: ctx.can('content:write') })
    })
    router.post('/:pid/write', async (c: any) => {
      const ctx = api.context(c, { permission: 'content:write' })
      return c.json({ actor: ctx.actor.kind, body: await c.req.json() })
    })
    router.get('/:pid/fail', () => { throw new PluginError(409, 'target_busy', 'Busy', { hint: 'Try later' }) })
  },
} as any)
const caller = definePlugin({
  name: 'caller', version: '1.0.0', calls: ['target', 'loopy', 'off'],
  routes(router: any, api: any) {
    router.get('/:pid/via', async (c: any) => {
      const ctx = api.context(c, { permission: null })
      const r = await ctx.plugins.call('target', 'GET', `/${ctx.project.id}/public`, { query: { q: 'hi' } })
      return c.json(r.data)
    })
    router.get('/:pid/ping', async (c: any) => {
      const ctx = api.context(c, { permission: null })
      return c.json((await ctx.plugins.call('loopy', 'GET', `/${ctx.project.id}/pong`)).data)
    })
  },
} as any)
const loopy = definePlugin({
  name: 'loopy', version: '1.0.0', calls: ['caller'],
  routes(router: any, api: any) {
    router.get('/:pid/pong', async (c: any) => {
      const ctx = api.context(c, { permission: null })
      return c.json((await ctx.plugins.call('caller', 'GET', `/${ctx.project.id}/ping`)).data)
    })
  },
} as any)
const sneaky = definePlugin({ name: 'sneaky', version: '1.0.0' })
const off = definePlugin({ name: 'off', version: '1.0.0', routes(router: any) { router.get('/:pid/x', (c: any) => c.json({})) } } as any)

const app = new App(loadConfig({ dataDir: join(dir, 'data'), publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-calls'
await quiet(() => app.plugins.register([target, caller, loopy, sneaky, off, { ...definePlugin({ name: 'badcalls', version: '1.0.0' }), calls: ['Not A Name'] } as any]))
const http = createHttpApp(app)
test.after(async () => { await app.plugins.dispose(); rmSync(dir, { recursive: true, force: true }) })

let pid = ''
let cookie = ''
let csrf = ''
async function call(method: string, path: string, opts: { body?: unknown; noAuth?: boolean } = {}) {
  const headers: Record<string, string> = {}
  if (!opts.noAuth && cookie) { headers.cookie = cookie; headers['x-csrf-token'] = csrf }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json }
}
const ctxFor = (name: string, perms: Permission[] | 'anonymous') => {
  const access = perms === 'anonymous' ? resolveAccess({ kind: 'anonymous' }, pid, () => undefined)
    : resolveAccess({ kind: 'token', token: app.admin.createToken({ projectId: pid, label: perms.join('+'), permissions: perms }).token }, pid, () => undefined)
  const project = app.project(pid)
  return app.plugins.context(app.plugins.plugins.get(name)!, project, app.dataset(project, 'production'), access) as any
}
const rejects = async (p: Promise<unknown>, status: number, code: string, hint?: RegExp) => {
  const e = await p.then(() => null, (err) => err)
  assert.ok(e, `expected ${code}`)
  assert.equal(e.status, status, e.message)
  assert.equal(e.code, code)
  if (hint) assert.match(e.hint ?? '', hint)
}

test('setup', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-calls', email: 'o@test.dev', password: 'password1234', projectName: 'Calls' } })
  assert.ok(s.status === 200 || s.status === 201, JSON.stringify(s.json))
  csrf = s.json.csrfToken
  pid = s.json.project.id
  assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { off: false } } })).status, 200)
})

test('declared calls are loaded and listed; an invalid calls list refuses the plugin', async () => {
  assert.deepEqual(app.plugins.plugins.get('caller')!.calls, ['target', 'loopy', 'off'])
  assert.ok(!app.plugins.plugins.has('badcalls'))
  assert.ok(app.plugins.loadErrors.some((e) => /badcalls.*calls must be a list/.test(e.message)), JSON.stringify(app.plugins.loadErrors))
  const listed = (await call('GET', `/v1/projects/${pid}/plugins/caller`)).json.plugin
  assert.deepEqual(listed.calls, ['target', 'loopy', 'off'])
  assert.throws(() => definePlugin({ name: 'x', version: '1.0.0', calls: ['x'] } as any), /calls must be a list/)
  const m = { manifestVersion: 1, name: 'm', version: '1.0.0', title: 'M', description: 'M', compatibility: { separe: '>=0.18.0', pluginApi: 2 } }
  assert.deepEqual(checkManifest({ ...m, calls: ['menus'] }).errors, [])
  assert.ok(checkManifest({ ...m, calls: 'menus' }).errors.some((e) => /calls/.test(e)))
})

test('a call runs the target route in-process as the caller, with the query and the dataset passed on', async () => {
  const r = await ctxFor('caller', ['content:read']).plugins.call('target', 'GET', `/${pid}/public`, { query: { q: 'x' } })
  assert.equal(r.status, 200)
  assert.deepEqual(r.data, { actor: 'token', dataset: 'production', q: 'x', canWrite: false })
  // Over HTTP, an anonymous website request stays anonymous in the called route.
  const via = await call('GET', `/plugins/caller/${pid}/via`, { noAuth: true })
  assert.equal(via.status, 200, JSON.stringify(via.json))
  assert.deepEqual(via.json, { actor: 'anonymous', dataset: 'production', q: 'hi', canWrite: false })
  // Writes go through the target's own permission check with the caller's access.
  const w = await ctxFor('caller', ['content:read', 'content:write']).plugins.call('target', 'POST', `/${pid}/write`, { body: { a: 1 } })
  assert.deepEqual(w.data, { actor: 'token', body: { a: 1 } })
})

test('denials: undeclared target, missing permission in the target, disabled target, other project, bad path, loops', async () => {
  // The permission: a plugin may only call what it declares.
  await rejects(ctxFor('sneaky', ['content:read']).plugins.call('target', 'GET', `/${pid}/public`), 403, 'plugin_call_not_declared', /calls: \["target"\]/)
  // The caller's access applies in the target: no content:write, no write.
  await rejects(ctxFor('caller', ['content:read']).plugins.call('target', 'POST', `/${pid}/write`, { body: {} }), 403, 'forbidden')
  await rejects(ctxFor('caller', 'anonymous').plugins.call('target', 'POST', `/${pid}/write`, { body: {} }), 401, 'unauthorized')
  // Only between enabled plugins.
  await rejects(ctxFor('caller', ['content:read']).plugins.call('off', 'GET', `/${pid}/x`), 404, 'plugin_disabled', /ctx\.plugins\.enabled/)
  // Calls stay in the caller's project.
  await rejects(ctxFor('caller', ['content:read']).plugins.call('target', 'GET', '/other-project/public'), 403, 'forbidden')
  await rejects(ctxFor('caller', ['content:read']).plugins.call('target', 'GET', `/${pid}/../caller/${pid}/via`), 400, 'bad_request')
  await rejects(ctxFor('caller', ['content:read']).plugins.call('target', 'GET', `/${pid}/nope`), 404, 'not_found')
  await rejects(ctxFor('caller', ['content:read']).plugins.call('caller', 'GET', `/${pid}/via`), 400, 'bad_request')
  // The target's error comes back with its status, code and hint.
  await rejects(ctxFor('caller', ['content:read']).plugins.call('target', 'GET', `/${pid}/fail`), 409, 'target_busy', /Try later/)
  // caller → loopy → caller is a loop.
  const loop = await call('GET', `/plugins/caller/${pid}/ping`, { noAuth: true })
  assert.equal(loop.status, 508, JSON.stringify(loop.json))
  assert.equal(loop.json.error.code, 'plugin_call_loop')
  assert.match(loop.json.error.hint, /circle/)
})
