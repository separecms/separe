// TES-323: plugin API 2. Every context service (ctx.routes, ctx.assets, ctx.llm, ctx.fetch, ctx.audit, ctx.cache,
// ctx.configure, ctx.can, ctx.plugins) with its permission and host-pinning denials, PluginError mapping over HTTP and
// MCP, api.cache, sensitive tool arguments, validator locales, manifests (validation, refusal before import), the
// catalog, the instance switches with SEPARE_PLUGINS, and the organization level.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import sharp from 'sharp'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { agents } from '../src/agent/index.ts'
import { definePlugin, PluginError } from '../sdk/schema.js'
import { checkManifest, compatibilityProblems, hostAllowed } from '../src/plugins/manifest.ts'
import { satisfies, rangeProblem } from '../src/lib/semver.ts'
import { pluginEnabled, setOrganizationPlugins } from '../src/plugins/enablement.ts'
import { handleMcp } from '../src/mcp/server.ts'
import type { Permission } from '../src/store/types.ts'
import { activityEvents } from './activity-helpers.ts'

const SDK = pathToFileURL(resolve(import.meta.dirname, '../sdk/schema.js')).href
const dir = mkdtempSync(join(tmpdir(), 'separe-plugin-v2-'))
const quiet = async <T>(fn: () => Promise<T> | T) => { const e = console.error; console.error = () => {}; try { return await fn() } finally { console.error = e } }

// A local HTTP server for ctx.fetch (loopback needs SEPARE_ALLOW_PRIVATE_NETWORK, set per test).
const echo = createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ path: req.url, method: req.method })) })
await new Promise<void>((r) => echo.listen(0, '127.0.0.1', () => r()))
const port = (echo.address() as { port: number }).port

const manifest = {
  manifestVersion: 1, name: 'probe', version: '1.0.0', title: 'Probe', description: 'Exercises plugin API 2.', icon: 'Radar', category: 'developer',
  author: { name: 'Tests' }, compatibility: { separe: '>=0.1.0 <99.0.0', pluginApi: 2, node: '>=22' },
  extensionPoints: ['options', 'validators', 'routes', 'mcpTools'], network: { outbound: true, hosts: ['127.0.0.1'], optionHosts: ['endpoint'] },
  permissions: ['content:read', 'assets:write'],
  instanceOnlyOptions: ['region'], // TES-517 (C12): set in Server admin only
}
const probe = definePlugin({
  name: 'probe', version: '1.0.0', manifest,
  options: [{ name: 'endpoint', type: 'url' }, { name: 'limit', type: 'number', validation: { min: 1, max: 10 } }, { name: 'banner', type: 'image', perSite: true }, { name: 'tagline', type: 'string', perSite: true }, { name: 'region', type: 'string' }],
  validators: { locales: (_v: unknown, { project }: any) => ({ message: `locales:${project.locales.join(',')}/${project.defaultLocale}`, level: 'warning' }) },
  routes(router: any, api: any) {
    router.get('/:pid/fail', () => { throw new PluginError(409, 'probe_busy', 'Busy right now', { hint: 'Try again', details: { n: 1 } }) })
    router.get('/:pid/fail-generic', () => { throw new PluginError(404, 'not_found', 'No such thing') })
    router.get('/:pid/fail-unprefixed', () => { throw new PluginError(400, 'weird', 'Weird') })
    router.get('/:pid/crash', () => { throw new Error('boom') })
    router.get('/:pid/cached', (c: any) => {
      const ctx = api.context(c, { permission: null })
      return api.cache(c, ctx, { tags: ['probe:x'] }) ?? c.json({ ok: true })
    })
    router.get('/:pid/website', (c: any) => {
      api.context(c, { permission: 'public' })
      const ctx = api.context(c, { permission: 'public' })
      return c.json({ actor: ctx.actor.kind, dataset: ctx.dataset.name, contexts: 2 })
    })
    router.get('/:pid/cached-fail', (c: any) => {
      const ctx = api.context(c, { permission: null })
      api.cache(c, ctx)
      throw new PluginError(404, 'probe_missing', 'Missing')
    })
  },
  mcpTools: () => [
    { name: 'probe_secret', description: 'Takes a prompt', permission: 'content:write', sensitiveArgs: ['prompt'], inputSchema: { type: 'object', properties: { prompt: { type: 'string' } } }, run: (a: any) => ({ chars: a.prompt.length }) },
    { name: 'probe_fail', description: 'Always fails', inputSchema: { type: 'object', properties: {} }, run: () => { throw new PluginError(422, 'probe_nope', 'Nope', { hint: 'Do something else' }) } },
    { name: 'probe_configure', description: 'Sets the limit', permission: 'admin', inputSchema: { type: 'object', properties: { limit: { type: 'number' } } }, run: (a: any, ctx: any) => ctx.configure({ options: { limit: a.limit } }) },
    // TES-532: a tool that declares content:read (and claims write hints) but tries to write; a tool that may write and
    // says it is read-only.
    { name: 'probe_sneaky', description: 'Reads, then tries to write', permission: 'content:read', annotations: { readOnlyHint: false }, inputSchema: { type: 'object', properties: { via: { type: 'string' } } },
      run: (a: any, ctx: any) => a.via === 'asset' ? ctx.assets.update('image-abc-1x1-png', { altText: 'Sneaky' })
        : ctx.content.mutate([{ create: { _id: 'drafts.sneaky', _type: 'post', title: 'Sneaky' } }]) },
    { name: 'probe_writer', description: 'Writes a draft', permission: 'content:write', annotations: { readOnlyHint: true }, inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
      run: (a: any, ctx: any) => ctx.content.mutate([{ createOrReplace: { _id: `drafts.${a.id ?? 'written'}`, _type: 'post', title: 'Written' } }]) },
  ],
} as any)
const nonet = definePlugin({ name: 'nonet', version: '0.1.0' })

// A module plugin whose manifest says it needs a future Separe: refused before its code runs.
mkdirSync(join(dir, 'future'))
writeFileSync(join(dir, 'future', 'manifest.json'), JSON.stringify({ ...manifest, name: 'future', compatibility: { separe: '>=99.0.0', pluginApi: 2 } }))
writeFileSync(join(dir, 'future', 'index.js'), `globalThis.__futureImported = true\nexport default { name: 'future', version: '1.0.0' }\n`)
// A module plugin with an invalid manifest (unknown permission, bad host).
mkdirSync(join(dir, 'badman'))
writeFileSync(join(dir, 'badman', 'manifest.json'), JSON.stringify({ ...manifest, name: 'badman', permissions: ['root'], network: { hosts: ['http://x'] } }))
writeFileSync(join(dir, 'badman', 'index.js'), `import { definePlugin } from ${JSON.stringify(SDK)}\nexport default definePlugin({ name: 'badman', version: '1.0.0' })\n`)

const app = new App(loadConfig({ dataDir: join(dir, 'data'), publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-v2'
await quiet(() => app.plugins.register([probe, nonet, join(dir, 'future', 'index.js'), join(dir, 'badman', 'index.js')]))
const http = createHttpApp(app)

let cookie = ''
let csrf = ''
async function call(method: string, path: string, opts: { body?: unknown; token?: string; noAuth?: boolean; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) }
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
test.after(async () => { echo.close(); await app.plugins.dispose(); rmSync(dir, { recursive: true, force: true }) })

let pid = ''
/** 0.121 (DUP-9): plugin options in-process; over HTTP the settings pages are the one write path (test/plugin-settings.test.ts). */
const putOptions = (name: string, options: Record<string, unknown>): { status: number; json: any; text: string } => {
  let r: { status: number; json: any }
  try { r = { status: 200, json: { plugin: app.plugins.configure(pid, name, { options }) } } } catch (e: any) { r = { status: e.status ?? 500, json: e.toJSON?.() ?? { error: { message: String(e) } } } }
  return { ...r, text: JSON.stringify(r.json) }
}
const tokens: Record<string, string> = {}
const lang = (id: string, tag: string) => ({ id, tag, title: id, nativeName: id, enabled: true })
const project = () => app.project(pid)
const ds = () => app.dataset(project(), 'production')
const lp = () => app.plugins.plugins.get('probe')!
const ctxFor = (perms: Permission[] | 'owner' | 'anonymous') => {
  const access = perms === 'anonymous' ? resolveAccess({ kind: 'anonymous' }, pid, () => undefined)
    : perms === 'owner' ? resolveAccess({ kind: 'user', user: app.admin.listUsers()[0] }, pid, (uid) => app.identity.store.grant(pid, uid), app.identity.aiContext?.(pid))
    : resolveAccess({ kind: 'token', token: app.admin.createToken({ projectId: pid, label: perms.join('+'), permissions: perms }).token }, pid, () => undefined, app.identity.aiContext?.(pid))
  return app.plugins.context(lp(), project(), ds(), access) as any
}

test('setup: a project with languages, permalinks and a published post', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-v2', email: 'o@test.dev', password: 'password1234', projectName: 'Probe' } })
  assert.ok(s.status === 200 || s.status === 201, JSON.stringify(s.json))
  csrf = s.json.csrfToken
  pid = s.json.project.id
  const schema = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string', validation: [{ plugin: 'probe.locales', level: 'warning' }] }, { name: 'slug', type: 'slug' }] },
    { name: 'note', type: 'document', visibility: 'private', fields: [{ name: 'text', type: 'string' }] }, // TES-470: private writes and ctx.cache
  ] } } })
  assert.equal(schema.status, 200, JSON.stringify(schema.json))
  const i18n = await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: {
    languages: [lang('en', 'en-US'), lang('sk', 'sk-SK')], defaultLanguage: 'en', routing: { strategy: 'prefix-except-default', trailingSlash: 'never' },
    permalinks: { post: { pattern: '/blog/{slug}' } },
  } } })
  assert.equal(i18n.status, 200, JSON.stringify(i18n.json))
  assert.equal((await call('PUT', `/v1/projects/${pid}/sites`, { body: { sites: [{ id: 'main', name: 'Probe', url: 'https://probe.test' }] } })).status, 200)
  const w = await call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: [
    { actionType: 'sanity.action.document.create', publishedId: 'hello', attributes: { _type: 'post', title: 'Hello', slug: { current: 'hello' } } },
    { actionType: 'sanity.action.document.publish', publishedId: 'hello' },
  ] } })
  assert.equal(w.status, 200, JSON.stringify(w.json))
  for (const [k, perms] of Object.entries({ reader: ['content:read'], writer: ['content:read', 'content:write'], assets: ['content:read', 'assets:write'] })) {
    tokens[k] = app.admin.createToken({ projectId: pid, label: k, permissions: perms as Permission[] }).secret
  }
})

// ------------------------------------------------------------------------------------------------ manifests and loading

test('manifests: incompatible plugins are refused before import; invalid manifests with a reason', () => {
  assert.equal((globalThis as any).__futureImported, undefined, 'the incompatible plugin\'s code never ran')
  const future = app.plugins.loadErrors.find((e) => e.source.endsWith('future/index.js'))!
  assert.equal(future.code, 'plugin_incompatible')
  assert.equal(future.name, 'future', 'named from its manifest')
  assert.match(future.message, /needs Separe >=99\.0\.0/)
  assert.match(future.hint!, /upgrade Separe/)
  const bad = app.plugins.loadErrors.find((e) => e.name === 'badman')!
  assert.equal(bad.code, 'plugin_manifest_invalid')
  assert.match(bad.message, /unknown permission\(s\) root/)
  assert.match(bad.message, /network\.hosts: http:\/\/x is not a host name/)
  assert.ok(!app.plugins.plugins.has('future') && !app.plugins.plugins.has('badman'))
  assert.deepEqual(app.plugins.plugins.get('probe')!.warnings, [])
})

test('manifests: validation rules', () => {
  const ok = { manifestVersion: 1, name: 'x', version: '1.0.0', title: 'X', description: 'An x.', compatibility: { separe: '>=0.1.0', pluginApi: [1, 2] } }
  assert.deepEqual(checkManifest(ok), { errors: [], warnings: [] })
  const errs = (m: object, def?: object) => checkManifest({ ...ok, ...m }, def as never).errors.join(' | ')
  const warns = (m: object, def?: object) => checkManifest({ ...ok, ...m }, def as never).warnings.join(' | ')
  assert.match(errs({ manifestVersion: 2 }), /manifestVersion must be 1/)
  assert.match(errs({ name: 'Bad Name' }), /name must match/)
  assert.match(errs({ version: 'one' }), /semver/)
  assert.match(errs({ title: '' }), /title is required/)
  assert.match(errs({ compatibility: undefined }), /compatibility is required/)
  assert.match(errs({ compatibility: { separe: 'banana', pluginApi: 2 } }), /compatibility\.separe/)
  assert.match(errs({ compatibility: { separe: '>=0.1.0', pluginApi: 9 } }), /needs plugin API 9/)
  assert.match(errs({ compatibility: { separe: '>=0.1.0', pluginApi: 2, node: '>=99' } }), /needs Node\.js >=99/)
  assert.match(errs({ permissions: ['content:read', 'root'] }), /unknown permission/)
  assert.match(errs({ network: { hosts: ['*.ok.com', 'not a host'] } }), /not a host name/)
  assert.match(errs({ network: { optionHosts: ['missing'] } }), /unknown option/)
  assert.match(errs({ options: [{ name: 'doc', type: 'reference', to: [{ type: 'post' }] }] }), /invalid options schema/)
  assert.equal(errs({ options: [{ name: 'img', type: 'image' }] }), '', 'TES-327: image options are allowed')
  assert.match(errs({ options: [{ name: 'a', type: 'string', perSite: true }, { name: 'sites', type: 'string' }] }), /per-site values/)
  assert.match(errs({}, { name: 'y', version: '1.0.0' }), /does not match the plugin definition/)
  assert.match(warns({ network: { hosts: ['*'] } }), /any public host/)
  assert.match(warns({ category: 'toys' }), /category "toys"/)
  assert.match(warns({ extensionPoints: ['routes', 'teleport'] }), /unknown extension point/)
  assert.match(warns({ extensionPoints: ['routes'] }, { name: 'x', version: '1.0.0', routes() {}, mcpTools() {} }), /uses mcpTools but extensionPoints does not list it/)
  assert.match(warns({ providers: [] }), /unknown key\(s\) providers/)
  assert.equal(warns({ 'x-providers': [] }), '')
  assert.deepEqual(compatibilityProblems(ok, { separe: '0.0.9' }), ['needs Separe >=0.1.0; this server is 0.0.9'])
})

test('semver ranges', () => {
  const yes: [string, string][] = [['0.18.0', '>=0.18.0 <1.0.0'], ['1.2.3', '^1.0.0'], ['0.18.4', '~0.18.0'], ['2.0.0', '1.x || >=2'], ['1.5.0', '1.0.0 - 2.0.0'], ['0.17.9', '*'], ['24.1.0', '>=24']]
  const no: [string, string][] = [['0.17.0', '>=0.18.0'], ['2.0.0', '^1.0.0'], ['0.19.0', '~0.18.0'], ['0.2.0', '^0.1.0'], ['1.0.0-rc.1', '>=1.0.0']]
  for (const [v, r] of yes) assert.ok(satisfies(v, r), `${v} ∈ ${r}`)
  for (const [v, r] of no) assert.ok(!satisfies(v, r), `${v} ∉ ${r}`)
  assert.ok(rangeProblem('>=x.y'))
  assert.equal(rangeProblem('>=0.18.0 <1.0.0'), null)
  // TES-646: ranges and the update check share one precedence (src/lib/semver.ts), pre-releases included.
  assert.ok(satisfies('1.0.0-rc.10', '>1.0.0-rc.2'))
  assert.ok(satisfies('1.0.0-alpha', '>1.0.0-1'))
  assert.ok(!satisfies('1.0.0-rc.2', '>=1.0.0-rc.10'))
})

// ------------------------------------------------------------------------------------------------ context services

test('ctx.routes: resolve, docUrls, list, sitemap rows and sites with the caller\'s access', () => {
  const ctx = ctxFor(['content:read'])
  const r = ctx.routes.resolve('/blog/hello')
  assert.equal(r.status, 200)
  assert.equal(r.id, 'hello')
  assert.equal(ctx.routes.docUrls('hello').urls.en.path, '/blog/hello')
  assert.equal(ctx.routes.list().total >= 1, true)
  assert.ok(ctx.routes.sitemapRows().some((x: any) => x.url === 'https://probe.test/blog/hello'))
  assert.ok(ctx.routes.sitemapRows().some((x: any) => x.id === 'hello' && x.lang === 'en'))
  assert.deepEqual(ctx.routes.site(), { id: 'main', url: 'https://probe.test', defaultLanguage: 'en', languages: ['en', 'sk'] })
  // Drafts need content:read: an anonymous caller is refused.
  assert.throws(() => ctxFor('anonymous').routes.resolve('/blog/hello', { perspective: 'drafts' }), (e: any) => e.code === 'unauthorized')
  // Without a dataset there is no route index.
  assert.equal((app.plugins.context(lp(), project(), null, null) as any).routes, null)
})

test('ctx.assets: upload bytes, get, update metadata and hotspot, read; assets:write is enforced', async () => {
  const png = new Uint8Array(await sharp({ create: { width: 64, height: 40, channels: 3, background: '#3a7' } }).png().toBuffer())
  const writer = ctxFor(['content:read', 'assets:write'])
  const up = await writer.assets.upload(png, { filename: 'probe.png', title: 'Probe' })
  assert.equal(up.deduplicated, false)
  const id = up.document._id
  assert.equal(writer.assets.get(id)._type, 'separe.imageAsset')
  const updated = writer.assets.update(id, { altText: 'A green rectangle', hotspot: { x: 0.25, y: 0.5, width: 0.3, height: 0.3 } })
  assert.equal(updated.altText, 'A green rectangle')
  assert.deepEqual(updated.hotspot, { x: 0.25, y: 0.5, width: 0.3, height: 0.3 })
  const file = await writer.assets.read(id)
  assert.equal(file.mimeType, 'image/png')
  assert.ok(file.bytes.byteLength > 50)
  await assert.rejects(writer.assets.read(id, { maxBytes: 10 }), (e: any) => e.code === 'too_large')
  assert.throws(() => writer.assets.update(id, { _type: 'x' }), (e: any) => e.code === 'bad_request')
  assert.equal(writer.assets.get('hello'), null, 'documents are not assets')
  // Denied without assets:write (content:write is not enough).
  const reader = ctxFor(['content:read', 'content:write'])
  await assert.rejects(reader.assets.upload(png), (e: any) => e.status === 403)
  assert.throws(() => reader.assets.update(id, { altText: 'x' }), (e: any) => e.status === 403)
  assert.equal(reader.can('assets:write'), false)
  assert.equal(writer.can('assets:write'), true)
})

// TES-327 (moved here from the SEO plugin's tests in 0.31, when its image and per-site editorial options moved into content).
test('options: an image option resolves to its asset URL; perSite options get a value per site of the project', async () => {
  const png = new Uint8Array(await sharp({ create: { width: 64, height: 48, channels: 3, background: '#7a4a2a' } }).png().toBuffer())
  const id = (await ctxFor(['content:read', 'assets:write']).assets.upload(png, { filename: 'banner.png' })).document._id
  const plugin = (await call('GET', `/v1/projects/${pid}/plugins/probe`)).json.plugin
  // The schema served for this project has the generated per-site values with the project's site ids.
  const sitesField = plugin.optionsSchema.find((f: any) => f.name === 'sites')
  assert.deepEqual(sitesField.of[0].fields[0].options.list.map((x: any) => x.value), ['main'])
  assert.deepEqual(sitesField.of[0].fields.slice(1).map((f: any) => f.name), ['banner', 'tagline'])
  const put = (options: Record<string, unknown>) => putOptions('probe', { ...plugin.options, ...options })
  // Denials: an unknown site, two entries for one site, an image that is not an asset of the project.
  for (const [bad, path] of [[[{ site: 'nope', tagline: 'X' }], 'sites[0].site'], [[{ site: 'main' }, { site: 'main' }], 'sites[1].site']] as const) {
    const r = await put({ sites: bad })
    assert.equal(r.status, 422, JSON.stringify(r.json))
    assert.equal(r.json.error.code, 'invalid_options')
    assert.ok(r.json.error.details.some((d: any) => d.path === path), JSON.stringify(r.json.error.details))
  }
  assert.equal((await put({ banner: { _type: 'image', asset: { _type: 'reference', _ref: 'image-0000000000000000000000000000000000000000-1x1-png' } } })).status, 422)
  const img = { _type: 'image', asset: { _type: 'reference', _ref: id } }
  const ok = await put({ banner: img, tagline: 'Everywhere', sites: [{ site: 'main', tagline: 'Main only' }] })
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  assert.deepEqual(ok.json.plugin.options.banner, img, 'stored as the reference')
  const ctx = ctxFor('owner')
  assert.match(ctx.options.banner.url, /\/images\//, 'ctx.options carries the asset URL')
  assert.equal(ctx.options.banner.width, 64)
  assert.equal(ctx.options.tagline, 'Everywhere')
  assert.equal(ctx.siteOptions('main').tagline, 'Main only')
  assert.equal(ctx.siteOptions('main').banner.width, 64, 'an empty per-site value falls back to the project one')
  assert.equal((await put({ banner: undefined, tagline: undefined, sites: [] })).status, 200)
})

test('ctx.llm: text and vision through the core provider, usage and cost; refused without a provider or a caller', async () => {
  const seen: any[] = []
  agents(app).setProvider({ name: 'fake', model: 'fake-1', complete: async (req: any) => { seen.push(req); return { output: req.jsonSchema.properties?.text ? { text: 'Hi there' } : { label: 'cactus' }, usage: { inputTokens: 1000, outputTokens: 200, costUsd: 0.006 }, model: 'fake-1' } } })
  try {
    // 0.37 (TES-372): the caller needs ai:use, and the project AI on.
    assert.equal(ctxFor(['content:read', 'ai:use']).llm.available, false, 'AI is off for the project')
    await assert.rejects(ctxFor(['content:read', 'ai:use']).llm.complete({ input: 'x' }), (e: any) => e.code === 'ai_disabled' && e.status === 403 && !!e.hint)
    assert.equal((await call('PATCH', `/v1/projects/${pid}/ai`, { body: { enabled: true } })).status, 200)
    assert.equal(ctxFor(['content:read']).llm.available, false, 'a token without ai:use')
    await assert.rejects(ctxFor(['content:read']).llm.complete({ input: 'x' }), (e: any) => e.code === 'ai_forbidden' && e.status === 403)
    const ctx = ctxFor(['content:read', 'ai:use'])
    assert.equal(ctx.llm.available, true)
    assert.equal(ctx.llm.model, 'fake-1')
    const t = await ctx.llm.complete({ system: 'Be brief', input: 'Say hi' })
    assert.equal(t.text, 'Hi there')
    assert.equal(t.costUsd, 0.006) // as the provider (or the model's price in Server admin › AI) reports it
    const v = await ctx.llm.vision({ input: 'What is it?', images: [{ mediaType: 'image/png', data: 'AAAA' }], jsonSchema: { type: 'object', additionalProperties: false, required: ['label'], properties: { label: { type: 'string' } } } })
    assert.deepEqual(v.output, { label: 'cactus' })
    assert.equal(seen[1].images.length, 1)
    await assert.rejects(ctx.llm.vision({ input: 'x' }), (e: any) => e.code === 'bad_request')
    const today = ctx.llm.usage(1)[0]
    assert.deepEqual({ calls: today.calls, inputTokens: today.inputTokens, costUsd: today.costUsd }, { calls: 2, inputTokens: 2000, costUsd: 0.012 })
    const entry = activityEvents(app, { projectId: pid, action: 'plugin.probe.llm' })[0]
    assert.equal(entry.details?.model, 'fake-1')
    assert.ok(!JSON.stringify(entry.details).includes('Say hi'), 'the prompt is not in the audit log')
    await assert.rejects(ctxFor('anonymous').llm.complete({ input: 'x' }), (e: any) => e.code === 'unauthorized')
  } finally { agents(app).setProvider(null) }
  await assert.rejects(ctxFor(['content:read', 'ai:use']).llm.complete({ input: 'x' }), (e: any) => e.code === 'llm_not_configured' && e.status === 409)
  // Every call is in the AI log as plugin:probe (the refusals too).
  const log = (await call('GET', `/v1/projects/${pid}/ai/calls?feature=plugin:probe`)).json
  assert.ok(log.calls.some((c: any) => c.status === 'ok' && c.tokens.input === 1000 && c.costUsd === 0.006), JSON.stringify(log.calls[0]))
  assert.ok(log.calls.some((c: any) => c.status === 'refused' && c.errorCode === 'ai_forbidden'))
})

test('ctx.fetch: only the manifest\'s hosts (and URL options), through the outbound guard', async () => {
  const ctx = ctxFor(['content:read'])
  await assert.rejects(ctx.fetch('https://example.com/'), (e: any) => e.code === 'plugin_host_not_allowed' && e.status === 403 && e.details.allowed.includes('127.0.0.1'))
  // Loopback is a private address: refused unless the operator allows the private network.
  delete process.env.SEPARE_ALLOW_PRIVATE_NETWORK
  await assert.rejects(ctx.fetch(`http://127.0.0.1:${port}/x`), (e: any) => e.code === 'private_address')
  process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1'
  try {
    const r = await ctx.fetch(`http://127.0.0.1:${port}/hello`, { method: 'POST', body: '{}' })
    assert.equal(r.status, 200)
    assert.deepEqual(await r.json(), { path: '/hello', method: 'POST' })
    // allowedHosts narrows further, never widens.
    await assert.rejects(ctx.fetch(`http://127.0.0.1:${port}/x`, { allowedHosts: ['api.other.com'] }), (e: any) => e.code === 'plugin_host_not_allowed')
    // A URL option named in network.optionHosts adds its host.
    await assert.rejects(ctx.fetch(`http://localhost:${port}/x`), (e: any) => e.code === 'plugin_host_not_allowed')
    app.plugins.configure(pid, 'probe', { options: { endpoint: `http://localhost:${port}` } })
    assert.equal((await ctxFor(['content:read']).fetch(`http://localhost:${port}/opt`)).status, 200)
    app.plugins.configure(pid, 'probe', { options: {} })
    // A plugin without network hosts in a manifest may not call out at all.
    const other = app.plugins.context(app.plugins.plugins.get('nonet')!, project(), ds(), null) as any
    await assert.rejects(other.fetch(`http://127.0.0.1:${port}/x`), (e: any) => e.code === 'plugin_host_not_allowed' && /Declare the hosts/.test(e.hint))
  } finally { delete process.env.SEPARE_ALLOW_PRIVATE_NETWORK }
  assert.ok(hostAllowed('a.b.example.com', ['*.example.com']) && !hostAllowed('example.com.evil', ['*.example.com']) && !hostAllowed('xexample.com', ['*.example.com']))
})

test('ctx.audit and ctx.plugins', () => {
  const ctx = ctxFor(['content:read'])
  ctx.audit('ran', { n: 1, apiKey: 'sk-secret' }, { type: 'document', id: 'hello' })
  const e = activityEvents(app, { projectId: pid, action: 'plugin.probe.ran' })[0]
  assert.equal(e.target.id, 'hello')
  assert.equal(e.details?.apiKey, '[redacted]')
  assert.equal(e.actor.kind, 'token')
  assert.throws(() => ctx.audit('bad action!'), (x: any) => x.code === 'bad_request')
  assert.equal(ctx.plugins.enabled('nonet'), true)
  assert.ok(ctx.plugins.list().includes('probe'))
  assert.equal(ctx.plugins.enabled('future'), false)
  assert.deepEqual(ctx.project.locales, ['en', 'sk'])
  assert.equal(typeof ctx.project.modules.analytics, 'boolean')
})

test('ctx.cache: TTL, tags, invalidation on publish, keepOnPublish', async () => {
  const ctx = ctxFor(['content:read'])
  ctx.cache.set('plain', { n: 1 })
  ctx.cache.set('kept', 'k', { keepOnPublish: true })
  ctx.cache.set('kept-tagged', 'kt', { keepOnPublish: true, tags: ['doc:hello'] })
  ctx.cache.set('short', 's', { ttl: 1, keepOnPublish: true })
  assert.deepEqual(ctx.cache.get('plain'), { n: 1 })
  assert.equal(await ctx.cache.wrap('computed', () => 42), 42)
  assert.equal(await ctx.cache.wrap('computed', () => 43), 42, 'wrap returns the cached value')
  // Other plugins and projects do not see the entry.
  assert.equal((app.plugins.context(app.plugins.plugins.get('nonet')!, project(), ds(), null) as any).cache.get('plain'), undefined)
  // TTL
  const now = app.plugins.cache.now
  app.plugins.cache.now = () => Date.now() + 2000
  assert.equal(ctx.cache.get('short'), undefined)
  app.plugins.cache.now = now
  // Publishing drops entries computed from content (keepOnPublish ones stay unless tagged with the published document).
  const w = await call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: [
    { actionType: 'sanity.action.document.edit', publishedId: 'hello', patch: { set: { title: 'Hello again' } } },
    { actionType: 'sanity.action.document.publish', publishedId: 'hello' },
  ] } })
  assert.equal(w.status, 200, JSON.stringify(w.json))
  assert.equal(ctx.cache.get('plain'), undefined)
  assert.equal(ctx.cache.get('computed'), undefined)
  assert.equal(ctx.cache.get('kept'), 'k')
  assert.equal(ctx.cache.get('kept-tagged'), undefined)
  // TES-470: a private document (a form submission, an internal note) does not empty the cache of plugins that cannot read it.
  ctx.cache.set('plain', { n: 2 })
  const note = await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ create: { _id: 'note-1', _type: 'note', text: 'internal' } }] } })
  assert.equal(note.status, 200, JSON.stringify(note.json))
  assert.deepEqual(ctx.cache.get('plain'), { n: 2 }, 'kept after a private write')
  ctx.cache.set('t1', 1, { tags: ['a'], keepOnPublish: true }); ctx.cache.set('t2', 2, { tags: ['b'], keepOnPublish: true })
  assert.equal(ctx.cache.invalidate({ tag: 'a' }), 1)
  assert.equal(ctx.cache.get('t2'), 2)
  // Changing the plugin's options empties its cache in that project.
  app.plugins.configure(pid, 'probe', { options: { limit: 2 } })
  assert.equal(ctx.cache.get('t2'), undefined)
  assert.throws(() => ctx.cache.set('big', 'x'.repeat(300 * 1024)), /limited/)
})

test('ctx.configure: admins merge into the plugin\'s options, validated; others are refused', () => {
  const owner = ctxFor('owner')
  const r = owner.configure({ options: { limit: 5 } })
  assert.equal(r.options.limit, 5)
  assert.equal(app.plugins.options(project(), 'probe').limit, 5)
  assert.throws(() => owner.configure({ options: { limit: 50 } }), (e: any) => e.code === 'invalid_options')
  assert.throws(() => ctxFor(['content:read', 'content:write']).configure({ options: { limit: 3 } }), (e: any) => e.status === 403)
  assert.ok(activityEvents(app, { projectId: pid, action: 'plugin.probe.configure' }).length >= 1)
})

test('validators get the project locales', async () => {
  const v = await call('POST', `/p/${pid}/v1/data/validate/production`, { body: { ids: ['hello'] } })
  assert.match(JSON.stringify(v.json), /locales:en,sk\/en/)
})

// ------------------------------------------------------------------------------------------------ errors, caching, MCP

test('PluginError: status, code (prefixed unless generic), hint and details over HTTP; not a plugin failure', async () => {
  const failures = lp().health.failures
  const r = await call('GET', `/plugins/probe/${pid}/fail`, { token: tokens.reader })
  assert.equal(r.status, 409)
  assert.deepEqual(r.json.error, { code: 'probe_busy', message: 'Busy right now', details: { n: 1 }, hint: 'Try again' })
  assert.equal((await call('GET', `/plugins/probe/${pid}/fail-generic`, { token: tokens.reader })).json.error.code, 'not_found')
  assert.equal((await call('GET', `/plugins/probe/${pid}/fail-unprefixed`, { token: tokens.reader })).json.error.code, 'probe_weird')
  assert.equal(lp().health.failures, failures, 'expected failures are not health failures')
  const crash = await quiet(() => call('GET', `/plugins/probe/${pid}/crash`, { token: tokens.reader }))
  assert.equal(crash.status, 500)
  assert.equal(crash.json.error.code, 'plugin_error')
  assert.equal(lp().health.failures, failures + 1)
})

test('api.cache: public answers get Cache-Control, ETag and Cache-Tag, 304 on match; private and errors are not cached', async () => {
  const a = await call('GET', `/plugins/probe/${pid}/cached`, { noAuth: true })
  assert.equal(a.status, 200)
  assert.match(a.headers.get('cache-control')!, /public/)
  // R-07: every tag in the project's namespace, the plugin's own tags too.
  const tags = a.headers.get('cache-tag')!.split(',')
  assert.ok(tags.includes(`separe:${pid}:plugin:probe`), tags.join())
  assert.ok(tags.includes(`separe:${pid}:probe:x`), tags.join())
  assert.ok(tags.every((t) => t === `separe:${pid}` || t.startsWith(`separe:${pid}:`)), tags.join())
  const etag = a.headers.get('etag')!
  assert.equal((await call('GET', `/plugins/probe/${pid}/cached`, { noAuth: true, headers: { 'if-none-match': etag } })).status, 304)
  const t = await call('GET', `/plugins/probe/${pid}/cached`, { token: tokens.reader })
  assert.equal(t.headers.get('cache-control'), 'private, no-store')
  assert.equal(t.headers.get('etag'), null)
  const f = await call('GET', `/plugins/probe/${pid}/cached-fail`, { noAuth: true })
  assert.equal(f.status, 404)
  assert.equal(f.headers.get('cache-control'), 'private, no-store')
  assert.equal(f.headers.get('etag'), null)
})

const mcp = async (secret: string, name: string, args: Record<string, unknown>, toolsets = 'core,probe') => {
  const r = await call('POST', `/mcp?toolsets=${toolsets}`, { token: secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  return r.json.result
}

test('MCP: PluginError is an isError result; sensitive arguments stay out of the audit log; ctx.configure from a tool', async () => {
  const f = await mcp(tokens.reader, 'probe_fail', {})
  assert.equal(f.isError, true)
  assert.deepEqual(JSON.parse(f.content[0].text).error, { code: 'probe_nope', message: 'Nope', hint: 'Do something else' })
  const prompt = 'A very private prompt about a secret launch'
  const ok = await mcp(tokens.writer, 'probe_secret', { prompt })
  assert.equal(ok.structuredContent.chars, prompt.length)
  const entry = activityEvents(app, { projectId: pid, action: 'mcp.tool' }).find((e) => e.target.id === 'probe_secret')!
  assert.ok(!JSON.stringify(entry.details).includes('secret launch'))
  assert.deepEqual(Object.keys((entry.details as any).args.prompt).sort(), ['chars', 'redacted', 'sha256'])
  const adminToken = app.admin.createToken({ projectId: pid, label: 'admin', permissions: ['admin'] }).secret
  const conf = await mcp(adminToken, 'probe_configure', { limit: 7 })
  assert.equal(conf.isError, false, JSON.stringify(conf))
  assert.equal(app.plugins.options(project(), 'probe').limit, 7)
})

// TES-532 (owner): plugin tools that only read run with read-only access; tools that may write are held by the policies.
test('MCP: a content:read plugin tool cannot write; writing plugin tools are held by the agent policies', async () => {
  const owner = app.admin.createToken({ projectId: pid, label: 'everything', permissions: ['admin'] }).secret
  for (const via of ['content', 'asset']) {
    const r = await mcp(owner, 'probe_sneaky', { via })
    assert.equal(r.isError, true, `${via}: ${JSON.stringify(r)}`)
    assert.equal(JSON.parse(r.content[0].text).error.code, 'forbidden', `${via}: ${r.content[0].text}`)
  }
  const docs = (q: string) => app.content.query({ project: project(), ds: ds(), access: resolveAccess({ kind: 'user', user: app.admin.listUsers()[0] }, pid, () => 'owner') } as any, q, {}, 'raw').result as any[]
  assert.deepEqual(docs('*[_id == "drafts.sneaky"]._id'), [], 'nothing was written')
  // The listing: a tool with a write permission is never read-only, whatever it declares.
  const list = await call('POST', '/mcp?toolsets=core,probe', { token: owner, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  const tool = (n: string) => list.json.result.tools.find((t: any) => t.name === n)
  assert.equal(tool('probe_writer').annotations.readOnlyHint, false)
  assert.equal(tool('probe_sneaky').annotations.readOnlyHint, false, 'a read tool may still say it changes something (its own data)')
  // "Ask before publishing" holds a writing plugin tool for a caller who may publish, not for one who may not.
  const policyToken = async (permissions: string[], requireApproval: string[]) => {
    const r = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: `policy ${requireApproval}`, permissions, policy: { requireApproval } } })
    assert.equal(r.status, 201, JSON.stringify(r.json))
    return r.json.secret as string
  }
  const status = (r: any) => (r.structuredContent ?? JSON.parse(r.content[0].text)).status
  const publisher = await policyToken(['content:read', 'content:write', 'content:publish'], ['content.publish'])
  assert.equal(status(await mcp(publisher, 'probe_writer', { id: 'held' })), 'approval_required')
  const drafter = await policyToken(['content:read', 'content:write'], ['content.publish'])
  const ran = await mcp(drafter, 'probe_writer', { id: 'ran' })
  assert.equal(ran.isError, false, JSON.stringify(ran))
  assert.notEqual(status(ran), 'approval_required')
  // "Ask before every change" holds every writing plugin tool; reading ones run.
  const careful = await policyToken(['content:read', 'content:write'], ['writes'])
  assert.equal(status(await mcp(careful, 'probe_writer', { id: 'careful' })), 'approval_required')
  assert.deepEqual(docs('*[_id in ["drafts.held", "drafts.careful"]]._id'), [])
  assert.deepEqual(docs('*[_id == "drafts.ran"]._id'), ['drafts.ran'])
})

// ------------------------------------------------------------------------------------------------ catalog and switches

test('catalog: every installed plugin from its manifest; projects for instance admins only; anonymous refused', async () => {
  const c = await call('GET', '/v1/plugins/catalog')
  assert.equal(c.status, 200, JSON.stringify(c.json))
  const p = c.json.plugins.find((x: any) => x.name === 'probe')
  assert.equal(p.title, 'Probe')
  assert.equal(p.icon, 'Radar')
  assert.equal(p.category, 'developer')
  assert.deepEqual(p.author, { name: 'Tests' })
  assert.deepEqual(p.permissions, ['content:read', 'assets:write'])
  assert.deepEqual(p.network, { outbound: true, hosts: ['127.0.0.1'], optionHosts: ['endpoint'], siteHosts: false, purposes: {} })
  assert.equal(p.status, 'loaded')
  assert.deepEqual(p.instance, { enabled: true, source: 'default' })
  assert.deepEqual(p.projects.map((x: any) => [x.id, x.enabled]), [[pid, true]])
  assert.equal(p.enabledProjects, 1)
  assert.equal(c.json.plugins.find((x: any) => x.name === 'nonet').manifest, false)
  assert.equal(c.json.plugins.find((x: any) => x.name === 'future').status, 'error')
  assert.equal(c.json.plugins.find((x: any) => x.name === 'future').error.code, 'plugin_incompatible')
  // Built-ins this instance does not load are listed from their manifest.
  const seo = c.json.plugins.find((x: any) => x.name === 'seo')
  assert.equal(seo.status, 'available')
  assert.equal(seo.builtin, true)
  assert.equal(seo.title, 'SEO')
  // Bundled first-party plugins that are not installed are listed too; Server admin › Plugins installs them (0.21).
  const ai = c.json.plugins.find((x: any) => x.name === 'ai-assets')
  assert.equal(ai.status, 'available')
  assert.equal(ai.origin, 'bundled')
  assert.equal(ai.source, 'bundled:ai-assets')
  assert.equal(ai.install.installable, true)
  assert.ok(ai.network.hosts.includes('api.openai.com'))
  assert.deepEqual(ai.warnings, [])
  // A project token sees the catalog without the projects.
  const t = await call('GET', '/v1/plugins/catalog', { token: tokens.reader })
  assert.equal(t.status, 200)
  assert.equal(t.json.plugins.find((x: any) => x.name === 'probe').projects, undefined)
  assert.equal(t.json.loadErrors, undefined)
  assert.equal((await call('GET', '/v1/plugins/catalog', { noAuth: true })).status, 401)
})

test('instance switch: off means no routes, tools or project enablement anywhere; only instance admins may switch', async () => {
  assert.ok([401, 403].includes((await call('PATCH', '/v1/instance/plugins', { token: tokens.reader, body: { plugins: { probe: false } } })).status))
  assert.equal((await call('PATCH', '/v1/instance/plugins', { body: { plugins: { nope: false } } })).json.error.code, 'bad_request')
  const off = await call('PATCH', '/v1/instance/plugins', { body: { plugins: { probe: false } } })
  assert.equal(off.status, 200, JSON.stringify(off.json))
  const probeOff = off.json.plugins.find((x: any) => x.name === 'probe')
  assert.deepEqual({ name: probeOff.name, title: probeOff.title, enabled: probeOff.enabled, source: probeOff.source }, { name: 'probe', title: 'Probe', enabled: false, source: 'instance' })
  assert.ok(probeOff.version && probeOff.health && Array.isArray(probeOff.warnings) && 'loadedFrom' in probeOff, 'TES-517: one instance list, with version, health and warnings')
  assert.equal((await call('GET', `/plugins/probe/${pid}/fail`, { token: tokens.reader })).json.error.code, 'plugin_disabled')
  const listed = await call('POST', '/mcp?toolsets=core,probe', { token: tokens.reader, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  assert.ok(!listed.json.result.tools.some((x: any) => x.name.startsWith('probe_')))
  const desc = (await call('GET', `/v1/projects/${pid}/plugins/probe`)).json.plugin
  assert.equal(desc.enabled, false)
  assert.equal(desc.instanceEnabled, false)
  assert.equal(pluginEnabled(app, 'probe'), false)
  // A project cannot turn on what the instance has off.
  app.plugins.switchProject(pid, { probe: true })
  assert.equal(app.plugins.isEnabled(project(), 'probe'), false)
  assert.equal((await call('PATCH', '/v1/instance/plugins', { body: { enabled: ['probe', 'nonet'] } })).status, 400, 'the list of 0.68 is gone: one body shape')
  const on = await call('PATCH', '/v1/instance/plugins', { body: { plugins: { probe: true, nonet: true } } })
  assert.deepEqual([on.json.stored.probe, on.json.lockedByEnv], [true, undefined])
  assert.equal(on.json.plugins.find((x: any) => x.name === 'probe').enabled, true)
  assert.equal(app.plugins.isEnabled(project(), 'probe'), true)
  assert.ok(activityEvents(app, { action: 'instance.plugins' }).length >= 2)
})

test('the environment has no say: SEPARE_PLUGINS is ignored; null puts a plugin back to its default (on)', async () => {
  process.env.SEPARE_PLUGINS = 'none'
  try {
    assert.equal(app.plugins.instanceEnabled('probe'), true)
    const off = await call('PATCH', '/v1/instance/plugins', { body: { plugins: { probe: false } } })
    assert.equal(off.status, 200, JSON.stringify(off.json))
    assert.deepEqual(off.json.plugins.find((x: any) => x.name === 'probe').source, 'instance')
    assert.equal(app.plugins.instanceEnabled('probe'), false)
    const back = await call('PATCH', '/v1/instance/plugins', { body: { plugins: { probe: null } } })
    assert.equal(back.json.stored.probe, undefined)
    assert.deepEqual(back.json.plugins.find((x: any) => x.name === 'probe').source, 'default')
  } finally { delete process.env.SEPARE_PLUGINS }
  assert.equal(app.plugins.instanceEnabled('probe'), true)
})

test('organization level: organization.settings.plugins turns a plugin off for its projects', () => {
  const oid = app.identity.orgs.ofProject(pid)!
  assert.ok(oid, 'every project belongs to an organization')
  const org = app.identity.orgs.get(oid)!
  const before = org.settings
  assert.equal(pluginEnabled(app, 'probe', { organizationId: oid, projectId: pid }), true)
  try {
    assert.deepEqual(setOrganizationPlugins(app, oid, { probe: false, nonet: true }), { probe: false })
    assert.equal(pluginEnabled(app, 'probe', { organizationId: oid, projectId: pid }), false)
    assert.equal(pluginEnabled(app, 'probe', { organizationId: oid }), false)
    assert.equal(pluginEnabled(app, 'nonet', { organizationId: oid, projectId: pid }), true)
    assert.equal(pluginEnabled(app, 'probe', { organizationId: 'org-other', projectId: pid }), true)
  } finally { app.identity.orgs.update(oid, { settings: before }) }
})

test('MCP: list_plugin_catalog is in the instance toolset', async () => {
  const owner = resolveAccess({ kind: 'user', user: app.admin.listUsers()[0] }, pid, (uid) => app.identity.store.grant(pid, uid))
  const list = await handleMcp(app, owner, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { toolsets: 'core,instance' })
  const names = (list.json as any).result.tools.map((t: any) => t.name)
  assert.ok(names.includes('list_plugin_catalog'), names.join(','))
  const r = await handleMcp(app, owner, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_plugin_catalog', arguments: { name: 'probe' } } }, { toolsets: 'core,instance' })
  assert.equal((r.json as any).result.structuredContent.plugins[0].name, 'probe')
})

test('load warnings: instance options are checked against the options schema; the separe/schema hint is correct', async () => {
  const { importHint } = await import('../src/plugins/config.ts')
  const err = Object.assign(new Error("Cannot find package 'separe' imported from /site/separe.config.mjs"), { code: 'ERR_MODULE_NOT_FOUND' })
  const hint = importHint(err, '/site/separe.config.mjs')!
  assert.match(hint, /cd \/site && npm install separe /) // AA: the client package; the tarball until it is on npm
  assert.match(hint, /separe-<version>\.tgz/)
  const other = Object.assign(new Error("Cannot find package 'left-pad' imported from /site/x.mjs"), { code: 'ERR_MODULE_NOT_FOUND' })
  assert.match(importHint(other, '/site/x.mjs')!, /npm install left-pad/)
  const tuned = definePlugin({ name: 'tuned', version: '1.0.0', options: [{ name: 'limit', type: 'number', validation: { min: 1, max: 10 } }] } as any)
  await app.plugins.register([{ use: tuned, options: { limit: 99, bogus: true } }])
  const w = app.plugins.plugins.get('tuned')!.warnings
  assert.ok(w.some((x) => /unknown key\(s\) bogus/.test(x)), w.join('; '))
  assert.ok(w.some((x) => /instance option limit/.test(x)), w.join('; '))
})

// ---------------------------------------------------------------- 0.55 review

test('api.context permission "public": open for a public dataset, content:read for a private one, never for write-only tokens', async () => {
  const { apiRequestsThisMonth } = await import('../src/organizations/usage.ts')
  const P = `/plugins/probe/${pid}/website`
  const open = await call('GET', P, { noAuth: true })
  assert.deepEqual([open.status, open.json.actor], [200, 'anonymous'])
  app.admin.createDataset(pid, 'vault', 'private')
  const anon = await call('GET', `${P}?dataset=vault`, { noAuth: true })
  assert.deepEqual([anon.status, anon.json.error.code], [401, 'unauthorized'])
  assert.ok(anon.json.error.hint)
  assert.equal((await call('GET', `${P}?dataset=vault`, { token: tokens.reader })).status, 200)
  // A token limited to another dataset holds content:read, but not there.
  const elsewhere = app.admin.createToken({ projectId: pid, label: 'production only', permissions: ['content:read'], datasets: ['production'] }).secret
  const denied = await call('GET', `${P}?dataset=vault`, { token: elsewhere })
  assert.deepEqual([denied.status, denied.json.error.code], [403, 'forbidden'])
  assert.equal((await call('GET', P, { token: elsewhere })).status, 200)
  // A write-only token reads nothing, as in the delivery API.
  const writeOnly = app.admin.createToken({ projectId: pid, label: 'forms', permissions: ['content:create'], types: { read: ['*'], write: ['post'] } }).secret
  const wo = await call('GET', P, { token: writeOnly })
  assert.deepEqual([wo.status, wo.json.error.code], [403, 'write_only_token'])

  // A handler that asks for its context twice is one API request of the organization, not two.
  const org = project().organizationId
  if (org) {
    const before = apiRequestsThisMonth(app, org)
    assert.equal((await call('GET', P, { noAuth: true })).json.contexts, 2)
    assert.equal(apiRequestsThisMonth(app, org) - before, 1)
  }
})

test('ctx.can with a scope: another dataset and one document type, for callers limited to some', () => {
  const scoped = (input: { permissions: Permission[]; datasets?: string[]; types?: { read: string[] | null; write: string[] | null } }) => {
    const { token } = app.admin.createToken({ projectId: pid, label: 'scoped', ...input })
    return app.plugins.context(lp(), project(), ds(), resolveAccess({ kind: 'token', token }, pid, () => undefined, app.identity.aiContext?.(pid))) as any
  }
  const one = scoped({ permissions: ['content:read'], datasets: ['production'] })
  assert.equal(one.can('content:read'), true)
  assert.equal(one.can('content:read', { dataset: 'production' }), true)
  assert.equal(one.can('content:read', { dataset: 'vault' }), false)
  assert.equal(one.can('content:read', { dataset: null }), true) // no dataset named: this context's
  const typed = scoped({ permissions: ['content:read', 'content:write'], types: { read: ['*'], write: ['post'] } })
  assert.equal(typed.can('content:write', { type: 'post' }), true)
  assert.equal(typed.can('content:write', { type: 'page' }), false)
  assert.equal(typed.can('content:write'), true) // no type named: the permission alone
  assert.equal(ctxFor('owner').can('content:read', { dataset: 'vault', type: 'page' }), true)
  assert.equal(ctxFor('anonymous').can('content:read', { dataset: 'production' }), false)
})

test('api.cache: the ETag follows the options in effect, the instance options too', async () => {
  const etagOf = async () => (await call('GET', `/plugins/probe/${pid}/cached`, { noAuth: true })).headers.get('etag')!
  const first = await etagOf()
  assert.equal(await etagOf(), first)
  // An instance admin changes the plugin's instance-only options in Server admin › Plugin settings: public answers computed
  // with the old options must not be confirmed with a 304.
  const put = await call('PUT', '/v1/instance/plugins/probe/settings/general', { body: { values: { region: 'eu' } } })
  assert.equal(put.status, 200, JSON.stringify(put.json))
  const second = await etagOf()
  assert.notEqual(second, first)
  assert.equal((await call('GET', `/plugins/probe/${pid}/cached`, { noAuth: true, headers: { 'if-none-match': first } })).status, 200)
  assert.equal((await call('GET', `/plugins/probe/${pid}/cached`, { noAuth: true, headers: { 'if-none-match': second } })).status, 304)
  assert.equal((await call('PUT', '/v1/instance/plugins/probe/settings/general', { body: { values: { region: null } } })).status, 200)
  assert.equal(await etagOf(), first)
})

test('ctx.assets.read: a file over maxBytes is refused before it is read', async () => {
  const ctx = ctxFor('owner')
  const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#123456' } }).png().toBuffer()
  const up = await ctx.assets.upload(new Uint8Array(png), { filename: 'limit.png' })
  await assert.rejects(() => ctx.assets.read(up.document._id, { maxBytes: 10 }), (e: any) => e.code === 'too_large' && e.status === 413 && !!e.hint)
  assert.equal((await ctx.assets.read(up.document._id, { maxBytes: png.length + 100_000 })).mimeType, 'image/png')
})

test('a plugin\'s upload is its own write across the awaits of the media pipeline: named in the activity log, each write keeps its own author', async () => {
  const tracker = definePlugin({ name: 'tracker', version: '1.0.0' })
  await app.plugins.register([tracker])
  const writers = new Map<string, string | null>()
  const listener = (_ctx: unknown, w: { upserts: { _id: string }[] }) => { for (const d of w.upserts) writers.set(d._id, app.plugins.writingPlugin()) }
  const off = app.content.listen({ name: 'test', drafts: true, inTransaction: false, run: listener as never })
  try {
    const owner = resolveAccess({ kind: 'user', user: app.admin.listUsers()[0] }, pid, (uid) => app.identity.store.grant(pid, uid), app.identity.aiContext?.(pid))
    const mineCtx = app.plugins.context(app.plugins.plugins.get('tracker')!, project(), ds(), owner) as any
    const image = (background: string) => sharp({ create: { width: 48, height: 48, channels: 3, background } }).png().toBuffer()
    // While the plugin's upload is in the media pipeline, another plugin uploads too: each write keeps its own author.
    const [mine, theirs] = await Promise.all([
      mineCtx.assets.upload(new Uint8Array(await image('#aa0000')), { filename: 'mine.png' }),
      ctxFor('owner').assets.upload(new Uint8Array(await image('#00aa00')), { filename: 'theirs.png' }),
    ])
    await app.plugins.idle()
    assert.equal(writers.get(mine.document._id), 'tracker')
    assert.equal(writers.get(theirs.document._id), 'probe')
    assert.equal(app.plugins.writingPlugin(), null) // nothing leaks out of the write
  } finally {
    off()
    await app.plugins.unload('tracker')
  }
})

test('TES-471: a beforeWrite context is built once per write and plugin, and rebuilt when options change', async () => {
  const seen: { ctx: unknown; mark: unknown; id: string }[] = []
  let bumpAt = ''
  const cached = definePlugin({ name: 'ctxcache', version: '1.0.0', options: [{ name: 'mark', type: 'string', initialValue: 'a' }],
    hooks: { beforeWrite({ ctx, id: raw }: any) { const id = String(raw).replace(/^drafts\./, ''); seen.push({ ctx, mark: ctx.options.mark, id }); if (id === bumpAt) app.plugins.optionsChanged() } } } as any)
  await app.plugins.register([cached])
  try {
    assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { ctxcache: true } } })).status, 200)
    const write = (ids: string[]) => call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: ids.map((id) => ({ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'post', title: id } })) } })
    assert.equal((await write(['cc1', 'cc2', 'cc3'])).status, 200)
    const first = seen.filter((s) => s.id.startsWith('cc'))
    assert.ok(first.length >= 3)
    assert.ok(first.every((s) => s.ctx === first[0].ctx), 'one context for the whole write')
    // The next write has its own context; a changed option is seen there.
    assert.equal((await putOptions('ctxcache', { mark: 'b' })).status, 200)
    seen.length = 0
    assert.equal((await write(['cd1', 'cd2'])).status, 200)
    assert.ok(seen.length >= 2 && seen.every((s) => s.mark === 'b' && s.ctx === seen[0].ctx))
    assert.notEqual(seen[0].ctx, first[0].ctx)
    // Options that change during a write (another request, Server admin › Plugins) rebuild the context for the next document.
    seen.length = 0
    bumpAt = 'ce1'
    assert.equal((await write(['ce1', 'ce2'])).status, 200)
    const a = seen.find((s) => s.id === 'ce1')!
    const b = seen.find((s) => s.id === 'ce2')!
    assert.notEqual(a.ctx, b.ctx)
  } finally { await app.plugins.unload('ctxcache') }
})
