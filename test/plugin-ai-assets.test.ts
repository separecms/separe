// 0.18 (H): the AI Assets plugin (plugins/ai-assets). Every provider is mocked: the plugin's mock provider for the
// end-to-end flows, and a fake transport for the real adapters (OpenAI, Gemini, Stability, Replicate). No network.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import sharp from 'sharp'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { agents } from '../src/agent/index.ts'
import { normalizeAssetFields } from '../src/media/fields.ts'
import { mediaLibrary } from '../src/media/library.ts'
import { sendsOut } from '../src/ai/runtime/taint.ts'
import { decideCall } from '../src/ai/autonomy.ts'
import type { Permission } from '../src/store/types.ts'

process.env.NODE_ENV = 'test' // the mock provider is only available in tests (or with SEPARE_AI_ASSETS_MOCK=1)
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-automation-secrets-0123' // the provider keys are sealed instance secrets
delete process.env.SEPARE_ALLOW_PRIVATE_NETWORK

const ROOT = resolve(import.meta.dirname, '..')
const PLUGIN = join(ROOT, 'plugins', 'ai-assets')
// The plugin is plain JS (no .d.ts); import its modules untyped.
const imp = (p: string) => import(join(PLUGIN, p) as string) as Promise<any>
const { default: pluginDef, manifest } = await imp('index.js')
// (filled below, once the manifest is loaded)
const http_ = await imp('lib/http.js')
const providers = await imp('lib/providers/index.js')
const { openAiSize } = await imp('lib/providers/openai.js')
const { geminiImages } = await imp('lib/providers/gemini.js')

const dir = mkdtempSync(join(tmpdir(), 'separe-ai-assets-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-1'
await app.plugins.register([{ use: join(PLUGIN, 'index.js'), enabled: true }])
const http = createHttpApp(app)

let cookie = ''
let csrf = ''
let pid = ''
/** 0.121 (DUP-9): plugin options in-process; over HTTP the settings pages are the one write path (test/plugin-settings.test.ts). */
const putOptions = (name: string, options: Record<string, unknown>): { status: number; json: any; text: string } => {
  let r: { status: number; json: any }
  try { r = { status: 200, json: { plugin: app.plugins.configure(pid, name, { options }) } } } catch (e: any) { r = { status: e.status ?? 500, json: e.toJSON?.() ?? { error: { message: String(e) } } } }
  return { ...r, text: JSON.stringify(r.json) }
}
async function call(method: string, path: string, body?: unknown, token?: string) {
  const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : { cookie, 'x-csrf-token': csrf }
  let payload: BodyInit | undefined
  if (body instanceof Uint8Array) { headers['content-type'] = 'image/png'; payload = body as BodyInit } else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body) }
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: payload })
  const set = res.headers.get('set-cookie')
  if (!token && set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  try { return { status: res.status, json: JSON.parse(text) } } catch { return { status: res.status, json: text as any } }
}
const anon = (method: string, path: string, body?: unknown) => http.request(`http://cms.test${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
const plug = (path: string) => `/plugins/ai-assets/${pid}${path}`
// TES-517 (C12): the provider, its keys and models are the server's (Server admin › Plugin settings, instanceOnlyOptions); the
// daily limit, style and credit line are set per project.
const INSTANCE_ONLY: string[] = []
async function configure(options: Record<string, unknown>) {
  const inst = Object.fromEntries(Object.entries(options).filter(([k]) => INSTANCE_ONLY.includes(k)))
  const proj = Object.fromEntries(Object.entries(options).filter(([k]) => !INSTANCE_ONLY.includes(k)))
  // TES-637: the instance options are saved per instance settings page (provider, cost); only the keys sent change.
  for (const page of ['provider', 'cost']) {
    const values = Object.fromEntries(Object.entries(inst).filter(([k]) => (['costPerImageUsd', 'maxDownloadMb'].includes(k) ? 'cost' : 'provider') === page))
    if (!Object.keys(values).length) continue
    const r = await call('PUT', `/v1/instance/plugins/ai-assets/settings/${page}`, { values })
    if (r.status !== 200) return r
  }
  await call('PATCH', `/v1/projects/${pid}/plugins`, { plugins: { 'ai-assets': true } })
  return putOptions('ai-assets', proj)
}
async function mcp(token: string, name: string, args: Record<string, unknown> = {}) {
  const r = await call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, token)
  return r.json.result ?? r.json
}
// 0.17: plugin tools are offered in the plugin's own tool set (and in `plugins`), not in the default `core` list.
const toolNames = async (token: string, toolsets = 'core,ai-assets') => (await call('POST', `/mcp?toolsets=${toolsets}`, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, token)).json.result.tools.map((t: any) => t.name) as string[]
const token = (permissions: Permission[]) => app.admin.createToken({ projectId: pid, label: `t-${permissions.join('-')}`, permissions }).secret
const getAsset = async (id: string) => (await call('GET', `/p/${pid}/v1/data/doc/production/${id}`)).json.documents[0]

INSTANCE_ONLY.push(...manifest.instanceOnlyOptions)

test.after(async () => { http_.setTransportForTests(null); await app.plugins.dispose(); rmSync(dir, { recursive: true, force: true }) })

// ------------------------------------------------------------------------------------------------ package

test('manifest, package and plugin definition agree', () => {
  const pkg = JSON.parse(readFileSync(join(PLUGIN, 'package.json'), 'utf8'))
  assert.equal(pluginDef.name, manifest.name)
  assert.equal(pluginDef.version, manifest.version)
  assert.equal(pkg.version, manifest.version)
  assert.equal(pluginDef.title, manifest.title)
  // The fields the SEO and GEO manifests share, plus this plugin's own (permissions, network, providers).
  for (const k of ['manifestVersion', 'name', 'title', 'description', 'version', 'author', 'license', 'keywords', 'icon', 'category', 'compatibility', 'extensionPoints', 'provides', 'options', 'permissions', 'network', 'x-providers']) assert.ok(manifest[k] !== undefined, `manifest.${k}`)
  assert.deepEqual(Object.keys(manifest.compatibility).sort(), ['node', 'pluginApi', 'separe'])
  assert.equal(pkg.separe.manifest, './manifest.json')
  assert.equal(pluginDef.options, manifest.options, 'the options schema comes from the manifest')
  assert.deepEqual([...pluginDef.mcpTools({ options: { provider: 'mock' } }).map((t: any) => t.name)].sort(), [...manifest.provides.mcpTools].sort())
  assert.equal(manifest.builtin, false)
  assert.equal(manifest.defaultEnabled, false)
  // Every provider's key is a secret option; the manifest lists the same providers as the code.
  const secrets = pluginDef.options.filter((o: any) => o.options?.secret).map((o: any) => o.name).sort()
  assert.deepEqual(secrets, manifest['x-providers'].map((p: any) => p.secret).filter(Boolean).sort())
  assert.deepEqual(manifest['x-providers'].map((p: any) => p.id), providers.PROVIDER_IDS)
  assert.deepEqual([...app.plugins.plugins.keys()], ['ai-assets'])
  assert.deepEqual(app.plugins.loadErrors, [])
})

test('the Studio module only imports the shared modules and names the Studio exports', () => {
  const shim = readFileSync(join(ROOT, 'admin/public/plugin-shims/studio.js'), 'utf8')
  const exported = new Set(shim.slice(shim.indexOf('export const {') + 14, shim.indexOf('} = M')).split(',').map((s) => s.trim()).filter(Boolean))
  for (const f of readdirSync(join(PLUGIN, 'studio')).filter((x) => x.endsWith('.js'))) {
    const src = readFileSync(join(PLUGIN, 'studio', f), 'utf8')
    for (const m of src.matchAll(/import\s+(?:\{([^}]*)\}|[\w*\s,{}]+)\s+from\s+'([^']+)'/g)) {
      assert.ok(['react', 'react-dom', '@separecms/studio'].includes(m[2]) || m[2].startsWith('./'), `${f} imports ${m[2]}`)
      if (m[2] === '@separecms/studio') for (const n of m[1].split(',').map((s) => s.trim()).filter(Boolean)) assert.ok(exported.has(n), `@separecms/studio has no export "${n}"`)
    }
  }
})

test('the Studio module only uses icons of the Studio\'s curated set (an unknown one crashes the panel)', () => {
  const set = readFileSync(join(ROOT, 'admin/src/components/plugins/icons.ts'), 'utf8')
  const block = set.slice(set.indexOf('export const icons = {'))
  const known = new Set([...block.slice(0, block.indexOf('\n}')).matchAll(/\b([A-Z][A-Za-z0-9]*)\b(?=\s*[:,}\n])/g)].map((m) => m[1]))
  const src = readFileSync(join(PLUGIN, 'studio/index.js'), 'utf8')
  const used = [...new Set([...src.matchAll(/icons\.([A-Za-z0-9]+)/g), ...src.matchAll(/icon: '([A-Za-z0-9]+)'/g)].map((m) => m[1]))]
  assert.deepEqual(used.filter((n) => !known.has(n)), [])
})

// ------------------------------------------------------------------------------------------------ setup & secrets

test('off until a provider is configured: no tools, 409 on writes, status says why', async () => {
  const s = await call('POST', '/v1/auth/setup', { setupToken: 'setup-1', email: 'o@test.dev', password: 'password1234', projectName: 'Site' })
  csrf = s.json.csrfToken
  pid = s.json.project.id
  app.admin.updateProject(pid, { settings: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'de', title: 'German' }], defaultLanguage: 'en' } } } as any)
  const st = await call('GET', plug('/status'))
  assert.equal(st.status, 200)
  assert.equal(st.json.configured, false)
  assert.equal(st.json.problem.code, 'ai_assets_not_configured')
  const g = await call('POST', plug('/generate'), { prompt: 'A red bicycle' })
  assert.equal(g.status, 409)
  assert.equal(g.json.error.code, 'ai_assets_not_configured')
  assert.ok(g.json.error.hint)
  const names = await toolNames(token(['content:read', 'assets:write']))
  assert.ok(!names.some((n) => n.startsWith('ai_assets_')))
  // The Studio module is served.
  const mod = await http.request('http://cms.test/admin/plugins/ai-assets/index.js')
  assert.equal(mod.status, 200)
})

test('API keys are secret options: never returned by the plugin API, the status route or MCP', async () => {
  const key = 'sk-proj-SECRETabcdef1234567890'
  const r = await configure({ provider: 'openai', openaiApiKey: key })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  // TES-466: instance-only options (the provider and its keys) are not part of the project's plugin list at all.
  assert.equal(r.json.plugin.options.openaiApiKey, undefined)
  assert.equal(r.json.plugin.options.provider, undefined)
  assert.equal(r.json.plugin.secrets.openaiApiKey, undefined)
  const inst = await call('GET', '/v1/instance/plugins/ai-assets/settings/provider')
  assert.equal(inst.json.secrets.openaiApiKey.set, true)
  assert.ok(!JSON.stringify(inst.json).includes(key))
  const list = await call('GET', `/v1/projects/${pid}/plugins`)
  const status = await call('GET', plug('/status'))
  assert.equal(status.json.configured, true)
  assert.equal(status.json.provider.id, 'openai')
  const t = token(['content:read', 'assets:write'])
  const viaMcp = await mcp(t, 'ai_assets_status')
  for (const body of [list.json, status.json, viaMcp, inst.json]) assert.ok(!JSON.stringify(body).includes(key), 'the key leaked')
  // A provider error that echoes the key is scrubbed before it reaches the client.
  http_.setTransportForTests(async () => ({ status: 401, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify({ error: { message: `Incorrect API key provided: ${key}` } })) }))
  const g = await call('POST', plug('/generate'), { prompt: 'A red bicycle' })
  http_.setTransportForTests(null)
  assert.equal(g.status, 502)
  assert.equal(g.json.error.code, 'ai_assets_provider_auth')
  assert.ok(!JSON.stringify(g.json).includes(key))
  const audit = await call('GET', `/v1/projects/${pid}/activity?pageSize=200`)
  assert.ok(!JSON.stringify(audit.json).includes(key), 'the key never reaches the audit log')
})

// ------------------------------------------------------------------------------------------------ generation

const LONG_PROMPT = 'A quiet harbour at dawn with fishing boats, gulls and a lighthouse on the rocks, pastel colours'

test('Studio flow: generate candidates, pick one, saved to the library with source metadata, credit line and audit entry', async () => {
  assert.equal((await configure({ provider: 'mock', maxImagesPerDay: 0 })).status, 200)
  const dry = await call('POST', plug('/generate'), { prompt: LONG_PROMPT, n: 2, dryRun: true })
  assert.equal(dry.json.dryRun, true)
  assert.equal(dry.json.estimatedCostUsd, 0)
  assert.equal((await call('GET', plug('/status'))).json.usage.images, 0, 'a dry run costs nothing')
  const g = await call('POST', plug('/generate'), { prompt: LONG_PROMPT, n: 2, aspectRatio: '16:9', style: 'watercolor', negativePrompt: 'text' })
  assert.equal(g.status, 200, JSON.stringify(g.json))
  assert.equal(g.json.saved, false)
  assert.equal(g.json.candidates.length, 2)
  assert.match(g.json.candidates[0].preview, /^data:image\/webp;base64,/)
  assert.ok(g.json.candidates[0].width > g.json.candidates[0].height, '16:9 is landscape')
  assert.equal(g.json.negativePromptApplied, true)
  const s = await call('POST', plug('/save'), { generationId: g.json.generationId, index: 1 })
  assert.equal(s.status, 200, JSON.stringify(s.json))
  assert.equal(s.json.imageValue.asset._ref, s.json.asset._id)
  const doc = await getAsset(s.json.asset._id)
  assert.equal(doc._type, 'separe.imageAsset')
  assert.equal(doc.source.name, 'ai')
  assert.equal(doc.source.model, 'mock-image-1')
  assert.equal(doc.source.prompt, LONG_PROMPT)
  assert.match(doc.source.id, /^mock:gen:/)
  assert.equal(doc.creditLine, 'AI-generated (mock-image-1)')
  assert.ok(doc.tags.includes('ai-generated'))
  assert.equal(doc.mimeType, 'image/png')
  assert.equal(doc.title, LONG_PROMPT.slice(0, 79) + '…')
  // Saving the same candidate twice returns the same asset; another person cannot claim it.
  assert.equal((await call('POST', plug('/save'), { generationId: g.json.generationId, index: 1 })).json.asset._id, s.json.asset._id)
  const other = await call('POST', plug('/save'), { generationId: g.json.generationId, index: 0 }, token(['content:read', 'assets:write']))
  assert.equal(other.status, 404)
  assert.equal(other.json.error.code, 'ai_assets_generation_expired')
  // The audit log has the cost and a prompt preview, never the full prompt.
  const audit = await call('GET', `/v1/projects/${pid}/activity?pageSize=200`)
  const e = audit.json.events.find((x: any) => x.action === 'plugin.ai-assets.generate' && x.details?.outcome === 'ok')
  assert.ok(e, 'generation audited')
  assert.equal(e.details.costUsd, 0)
  assert.equal(e.details.images, 2)
  assert.equal(e.details.promptChars, LONG_PROMPT.length)
  assert.ok(!JSON.stringify(audit.json.events.filter((x: any) => x.action.startsWith('plugin.ai-assets'))).includes(LONG_PROMPT))
  assert.equal((await call('GET', plug('/status'))).json.usage.images, 2)
})

test('agent path: MCP generate_image saves to the library, dry run first, annotations', async () => {
  const t = token(['content:read', 'assets:write'])
  const list = (await call('POST', '/mcp?toolsets=ai-assets', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, t)).json.result.tools
  const gen = list.find((x: any) => x.name === 'ai_assets_generate_image')
  assert.ok(gen)
  assert.equal(gen.annotations.readOnlyHint, false)
  assert.equal(gen.annotations.openWorldHint, true)
  assert.equal(list.find((x: any) => x.name === 'ai_assets_status').annotations.readOnlyHint, true)
  for (const n of ['ai_assets_status', 'ai_assets_generate_image', 'ai_assets_edit_image']) assert.ok(list.some((x: any) => x.name === n), n)
  const dry = await mcp(t, 'ai_assets_generate_image', { prompt: 'A blue teapot on a wooden table', dryRun: true })
  assert.equal(dry.structuredContent.dryRun, true)
  const r = await mcp(t, 'ai_assets_generate_image', { prompt: 'A blue teapot on a wooden table', aspectRatio: '3:2', altText: 'A blue teapot' })
  assert.equal(r.isError, false, JSON.stringify(r))
  const out = r.structuredContent
  assert.equal(out.saved, true)
  assert.equal(out.assets.length, 1)
  const doc = await getAsset(out.assets[0].asset._id)
  assert.equal(doc.source.name, 'ai')
  assert.equal(doc.altText, 'A blue teapot')
  assert.equal(out.assets[0].imageValue.alt, 'A blue teapot')
})

test('MCP toolsets: not in the default list, offered by the plugin\'s toolset, named in get_project_context', async () => {
  const t = token(['content:read', 'assets:write'])
  assert.ok(!(await toolNames(t, 'core')).some((n) => n.startsWith('ai_assets_')))
  for (const ts of ['ai-assets', 'core,ai-assets']) assert.ok((await toolNames(t, ts)).includes('ai_assets_generate_image'), ts)
  const ctx = (await mcp(t, 'get_project_context', { setup: false, tools: true })).structuredContent
  const set = ctx.toolsets.available.find((x: any) => x.name === 'ai-assets')
  assert.ok(set && set.tools.includes('ai_assets_edit_image'), JSON.stringify(ctx.toolsets.available))
})

test('TES-551: ai_assets_status reads stored data only (egress: false); the tools that call the provider wait in a tainted run', () => {
  const tok = app.admin.createToken({ projectId: pid, label: 'egress', permissions: ['content:read', 'assets:write'] }).token
  const tools = app.plugins.tools(app.project(pid)!, app.identity.access({ kind: 'token', token: tok }, pid), '').filter((t) => t.plugin === 'ai-assets')
  assert.deepEqual(tools.map((t) => t.name).sort(), [...manifest.provides.mcpTools].sort())
  for (const t of tools) {
    const out = t.name !== 'ai_assets_status'
    assert.equal(sendsOut(t, {}), out, t.name)
    const d = decideCall('auto', { name: t.name, group: 'plugins.tools', annotations: t.annotations, egress: sendsOut(t, {}) }, { tainted: true })
    assert.equal(d.kind === 'approval', out, t.name)
  }
})

test('TES-321: project options are validated on the plugin route; keys are the server\'s; the project PATCH refuses settings.plugins', async () => {
  const viaPatch = await call('PATCH', `/v1/projects/${pid}`, { settings: { plugins: { 'ai-assets': { options: { maxImagesPerDay: 0 } } } } })
  assert.deepEqual([viaPatch.status, viaPatch.json.error.code], [400, 'bad_request'])
  const bad = await putOptions('ai-assets', { maxImagesPerDay: -5 })
  assert.equal(bad.status, 422, JSON.stringify(bad.json))
  assert.equal(bad.json.error.code, 'invalid_options')
  // TES-517 (C12): a project cannot set an instance-only option (a key, the provider).
  const key = await putOptions('ai-assets', { maxImagesPerDay: 0, openaiApiKey: 'sk-proj-PATCHED0123456789' })
  assert.equal(key.status, 422, JSON.stringify(key.json))
  assert.equal(key.json.error.code, 'plugin_option_instance_only')
  const ok = await putOptions('ai-assets', { maxImagesPerDay: 0 })
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  const proj = await call('GET', `/v1/projects/${pid}`)
  for (const k of ['sk-proj-SECRET', 'sk-proj-PATCHED']) assert.ok(!JSON.stringify(proj.json).includes(k) && !JSON.stringify(ok.json).includes(k) && !JSON.stringify(key.json).includes(k), `no key in the project settings (${k})`)
  // The server's level refuses project options (one home per option).
  const wrong = await call('PUT', '/v1/instance/plugins/ai-assets/settings/cost', { values: { maxImagesPerDay: 5 } })
  assert.equal(wrong.status, 422)
  assert.equal(wrong.json.error.code, 'invalid_options')
  assert.ok(wrong.json.error.hint)
})

test('permission denial: assets:write is required on HTTP and MCP; anonymous gets 401', async () => {
  const reader = token(['content:read'])
  const h1 = await call('POST', plug('/generate'), { prompt: 'A red bicycle' }, reader)
  assert.equal(h1.status, 403)
  for (const path of ['/save', '/edit']) assert.equal((await call('POST', plug(path), {}, reader)).status, 403, path)
  assert.equal((await call('GET', plug('/status'), undefined, reader)).status, 200, 'reading the status is fine')
  const names = await toolNames(reader)
  assert.ok(names.includes('ai_assets_status'))
  assert.ok(!names.includes('ai_assets_generate_image'), 'write tools are not listed without assets:write')
  const r = await mcp(reader, 'ai_assets_generate_image', { prompt: 'A red bicycle' })
  assert.ok(r.isError || r.error, JSON.stringify(r))
  const a = await anon('POST', plug('/generate'), { prompt: 'A red bicycle' })
  assert.equal(a.status, 401)
})

test('daily limit per project: 429 with details, parallel requests cannot overshoot, dry run reports it', async () => {
  const used = (await call('GET', plug('/status'))).json.usage.images
  await configure({ provider: 'mock', maxImagesPerDay: used + 3 })
  const ok = await call('POST', plug('/generate'), { prompt: 'Limit test one', n: 2 })
  assert.equal(ok.status, 200)
  const over = await call('POST', plug('/generate'), { prompt: 'Limit test two', n: 2 })
  assert.equal(over.status, 429)
  assert.equal(over.json.error.code, 'ai_assets_daily_limit')
  assert.equal(over.json.error.details.remaining, 1)
  assert.match(over.json.error.hint, /at most 1/)
  const dry = await call('POST', plug('/generate'), { prompt: 'Limit test three', n: 2, dryRun: true })
  assert.equal(dry.json.wouldExceedDailyLimit, true)
  const both = await Promise.all([call('POST', plug('/generate'), { prompt: 'Race a' }), call('POST', plug('/generate'), { prompt: 'Race b' })])
  assert.deepEqual(both.map((x) => x.status).sort(), [200, 429])
  assert.equal((await call('GET', plug('/status'))).json.usage.remaining, 0)
  await configure({ provider: 'mock', maxImagesPerDay: 0 })
})

// ------------------------------------------------------------------------------------------------ alt text

test('edits: variation, background removal and extend with the mock; unsupported operations explain who can', async () => {
  const id = (await call('POST', plug('/generate'), { prompt: 'Edit me', save: true })).json.assets[0].asset._id
  const ext = await call('POST', plug('/edit'), { assetId: id, operation: 'extend', aspectRatio: '16:9', save: true })
  assert.equal(ext.status, 200, JSON.stringify(ext.json))
  const doc = await getAsset(ext.json.assets[0].asset._id)
  assert.ok(doc.metadata.dimensions.width > doc.metadata.dimensions.height)
  assert.match(doc.title, /extended to 16:9/)
  assert.equal(doc.source.name, 'ai')
  const bg = await call('POST', plug('/edit'), { assetId: id, operation: 'remove-background' })
  assert.equal(bg.json.candidates.length, 1)
  await configure({ provider: 'openai', openaiApiKey: 'sk-test-0000000000000000' })
  const no = await call('POST', plug('/edit'), { assetId: id, operation: 'remove-background' })
  assert.equal(no.status, 422)
  assert.equal(no.json.error.code, 'ai_assets_unsupported')
  assert.match(no.json.error.hint, /Stability AI/)
  await configure({ provider: 'mock', maxImagesPerDay: 0 })
})

test('TES-547: an AI edit saved as the next version through replace; ai:use, scope and private datasets', async () => {
  const id = (await call('POST', plug('/generate'), { prompt: 'Version me', save: true })).json.assets[0].asset._id
  assert.equal((await call('PATCH', `/p/${pid}/v1/assets/production/${id}`, { altText: 'A harbour', tags: ['harbour'] })).status, 200)
  // TES-546: the image sits in a folder; its AI versions stay there.
  const folder = (await call('POST', `/p/${pid}/v1/assets/production/folders`, { name: 'AI edits' })).json.folder.id
  assert.equal((await call('POST', `/p/${pid}/v1/assets/production/bulk`, { action: 'update', ids: [id], folder })).status, 200)
  const st = (await call('GET', plug('/status'))).json
  assert.equal(st.edit.available, true, JSON.stringify(st.edit))
  assert.ok(st.edit.operations.includes('variation'))
  const r = await call('POST', plug('/edit'), { assetId: id, operation: 'variation' })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const gen = r.json.generationId
  // Saving a generated (not edited) image as a version is refused.
  const plain = await call('POST', plug('/generate'), { prompt: 'Plain one' })
  assert.equal((await call('POST', plug('/save'), { generationId: plain.json.generationId, index: 0, replace: true })).json.error.code, 'bad_request')
  const dry = await call('POST', plug('/save'), { generationId: gen, index: 0, replace: true, dryRun: true })
  assert.equal(dry.status, 200, JSON.stringify(dry.json))
  assert.deepEqual([dry.json.dryRun, dry.json.previousId, dry.json.replace], [true, id, true])
  assert.equal((await getAsset(id)).replacedBy, undefined, 'a dry run writes nothing')
  const saved = await call('POST', plug('/save'), { generationId: gen, index: 0, replace: true, scope: 'drafts' })
  assert.equal(saved.status, 200, JSON.stringify(saved.json))
  const fresh = await getAsset(saved.json.newId)
  assert.deepEqual([fresh.replaces, fresh.altText, fresh.tags.includes('harbour')], [id, 'A harbour', true])
  assert.equal((await getAsset(id)).replacedBy, saved.json.newId, 'the old file is an earlier version')
  assert.deepEqual([fresh.folder, (await getAsset(id)).folder], [folder, folder], 'the new version and the old file stay in the folder')
  // MCP: asVersion saves through the same path. It needs confirm: true; its dry run plans the save without the provider.
  const t = token(['content:read', 'content:write', 'content:publish', 'assets:write'])
  const unconfirmed = await mcp(t, 'ai_assets_edit_image', { assetId: saved.json.newId, operation: 'variation', asVersion: true, scope: 'drafts' })
  assert.equal(unconfirmed.isError, true)
  assert.match(unconfirmed.content[0].text, /confirmation_required/)
  const before = (await call('GET', plug('/status'))).json.usage.images
  const plan = await mcp(t, 'ai_assets_edit_image', { assetId: saved.json.newId, operation: 'variation', asVersion: true, dryRun: true })
  assert.ok(!plan.isError, JSON.stringify(plan))
  assert.deepEqual([plan.structuredContent.version.previousId, plan.structuredContent.version.allowed], [saved.json.newId, true])
  assert.equal((await call('GET', plug('/status'))).json.usage.images, before, 'a dry run calls no provider')
  const listed = (await call('POST', '/mcp?toolsets=core,ai-assets', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, t)).json.result.tools.find((x: any) => x.name === 'ai_assets_edit_image')
  assert.equal(listed.annotations.destructiveHint, true)
  const m = await mcp(t, 'ai_assets_edit_image', { assetId: saved.json.newId, operation: 'variation', asVersion: true, scope: 'drafts', confirm: true })
  assert.ok(!m.isError, JSON.stringify(m))
  assert.equal(m.structuredContent.previousId, saved.json.newId)
  assert.equal((await mcp(token(['content:read']), 'ai_assets_edit_image', { assetId: m.structuredContent.newId, operation: 'variation', asVersion: true, confirm: true })).isError, true)
  // An earlier version is refused before the provider is paid.
  const old = await mcp(t, 'ai_assets_edit_image', { assetId: saved.json.newId, operation: 'variation', asVersion: true, confirm: true })
  assert.equal(old.isError, true)
  assert.match(old.content[0].text, /not_current_version/)
  assert.equal((await call('GET', plug('/status'))).json.usage.images, before + 1, 'only the confirmed edit was paid for')
  // When the save fails after the provider was paid, the result stays a candidate: the error names its generationId.
  const lib = mediaLibrary(app)
  const real = lib.replace
  lib.replace = async () => { throw Object.assign(new Error('Disk full'), { status: 507, code: 'storage_full' }) }
  try {
    const failed = await mcp(t, 'ai_assets_edit_image', { assetId: m.structuredContent.newId, operation: 'variation', asVersion: true, scope: 'drafts', confirm: true })
    assert.equal(failed.isError, true)
    const err = JSON.parse(failed.content[0].text).error
    assert.ok(err.details.generationId, JSON.stringify(err))
    lib.replace = real
    const kept = await call('POST', plug('/save'), { generationId: err.details.generationId, index: 0 }, t)
    assert.equal(kept.status, 200, JSON.stringify(kept.json))
  } finally { lib.replace = real }
  // With the server's LLM set up, AI edits are for people with ai:use (without one, nobody has it, and the edit stays
  // open to everyone who may edit the image, as above).
  await call('PATCH', `/v1/projects/${pid}/ai`, { enabled: true })
  agents(app).setProvider({ name: 'fake', model: 'fake', complete: async () => { throw new Error('an edit never calls the LLM') } })
  try {
    const noAiToken = token(['content:read', 'assets:write'])
    const noAi = (await call('GET', plug('/status'), undefined, noAiToken)).json.edit
    assert.deepEqual([noAi.available, noAi.canUseAi], [false, false])
    // The server enforces it too, on the route and the tool.
    const r1 = await call('POST', plug('/edit'), { assetId: m.structuredContent.newId, operation: 'variation' }, noAiToken)
    assert.deepEqual([r1.status, r1.json.error.code], [403, 'ai_forbidden'])
    assert.equal((await mcp(noAiToken, 'ai_assets_edit_image', { assetId: m.structuredContent.newId, operation: 'variation' })).isError, true)
    const aiToken = token(['content:read', 'assets:write', 'ai:use'])
    assert.equal((await call('GET', plug('/status'), undefined, aiToken)).json.edit.available, true)
    // TES-1019: generating follows the same rule, a dry run too, and nothing reaches the provider.
    const st = (await call('GET', plug('/status'), undefined, noAiToken)).json
    assert.deepEqual([st.canWrite, st.generate.available], [true, false])
    assert.match(st.generate.hint, /Settings › AI › Access/)
    for (const body of [{ prompt: 'A red bicycle' }, { prompt: 'A red bicycle', dryRun: true }, { prompt: 'A red bicycle', save: true }]) {
      const g = await call('POST', plug('/generate'), body, noAiToken)
      assert.deepEqual([g.status, g.json.error?.code], [403, 'ai_forbidden'], JSON.stringify(body))
    }
    assert.equal((await mcp(noAiToken, 'ai_assets_generate_image', { prompt: 'A red bicycle' })).isError, true)
    assert.equal((await call('GET', plug('/status'))).json.usage.images, st.usage.images, 'no image was made')
    assert.equal((await call('GET', plug('/status'), undefined, aiToken)).json.generate.available, true)
    assert.equal((await call('POST', plug('/generate'), { prompt: 'A red bicycle', dryRun: true }, aiToken)).status, 200)
  } finally { agents(app).setProvider(null) }
  // With the AI module off, nobody edits or generates with AI, an administrator neither.
  const ps = app.admin.project(pid)!.settings as any
  app.admin.updateProject(pid, { settings: { ...ps, modules: { ...(ps.modules ?? {}), ai: false } } })
  try {
    assert.equal((await call('GET', plug('/status'))).json.edit.available, false)
    const off = await call('POST', plug('/edit'), { assetId: m.structuredContent.newId, operation: 'variation' })
    assert.deepEqual([off.status, off.json.error.code], [403, 'ai_disabled'])
    const g = await call('POST', plug('/generate'), { prompt: 'A red bicycle' })
    assert.deepEqual([g.status, g.json.error.code], [403, 'ai_disabled'])
    assert.deepEqual((await call('GET', plug('/status'))).json.generate, { available: false, reason: 'AI is switched off in this project', hint: 'A project admin turns the AI module on in Settings › Modules & plugins' })
  } finally { app.admin.updateProject(pid, { settings: { ...ps, modules: ps.modules ?? {} } }) }
  // A private dataset: its images are not sent unless the project allows it (settings.ai.privateMedia).
  assert.equal((await call('POST', `/v1/projects/${pid}/datasets`, { name: 'vault', visibility: 'private' })).status, 201)
  const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#345678' } }).png().toBuffer()
  const up = await call('POST', `/p/${pid}/v1/assets/images/vault?filename=v.png`, new Uint8Array(png))
  assert.equal(up.status, 201, JSON.stringify(up.json))
  const vault = (path: string) => `${plug(path)}?dataset=vault`
  const vs = (await call('GET', vault('/status'))).json
  assert.deepEqual([vs.edit.available, vs.edit.privateDataset], [false, true])
  const refused = await call('POST', vault('/edit'), { assetId: up.json.document._id, operation: 'variation' })
  assert.equal(refused.status, 403, JSON.stringify(refused.json))
  assert.equal(refused.json.error.code, 'ai_private_media')
  const settings = app.admin.project(pid)!.settings as any
  app.admin.updateProject(pid, { settings: { ...settings, ai: { ...(settings.ai ?? {}), privateMedia: true } } })
  assert.equal((await call('GET', vault('/status'))).json.edit.available, true)
  assert.equal((await call('POST', vault('/edit'), { assetId: up.json.document._id, operation: 'variation' })).status, 200)
  app.admin.updateProject(pid, { settings })
})

test('TES-982: an AI edit of a private image is private: saved at once, as a candidate later, and when only its folder is private', async () => {
  await configure({ provider: 'mock', maxImagesPerDay: 0 })
  const settings = app.admin.project(pid)!.settings as any
  app.admin.updateProject(pid, { settings: { ...settings, ai: { ...(settings.ai ?? {}), privateMedia: true } } })
  const A = `/p/${pid}/v1/assets/production`
  const make = async (prompt: string) => (await call('POST', plug('/generate'), { prompt, save: true })).json.assets[0].asset._id as string
  const update = async (ids: string[], change: Record<string, unknown>) => assert.equal((await call('POST', `${A}/bulk`, { action: 'update', ids, ...change })).status, 200)
  const state = async (id: string) => (await call('GET', `${A}/${id}`)).json.asset.visibility
  const closed = async (id: string) => { assert.equal(await state(id), 'private'); assert.equal((await anon('GET', new URL((await getAsset(id)).url).pathname)).status, 403) }
  const edit = async (assetId: string, body: Record<string, unknown> = {}) => { const r = await call('POST', plug('/edit'), { assetId, operation: 'variation', ...body }); assert.equal(r.status, 200, JSON.stringify(r.json)); return r.json }
  try {
    const own = await make('A secret prototype'), inside = await make('A secret drawing')
    await update([own], { visibility: 'private' })
    const folder = (await call('POST', `${A}/folders`, { name: 'Prototypes', visibility: 'private' })).json.folder.id
    await update([inside], { folder })
    for (const id of [own, inside]) {
      for (const [operation, extra] of [['variation', {}], ['remove-background', {}], ['extend', { aspectRatio: '16:9' }]] as const) {
        const saved = (await edit(id, { operation, ...extra, save: true })).assets[0].asset
        assert.equal(saved.visibility, 'private', operation)
        await closed(saved._id)
      }
    }
    // A candidate remembers that its source was private, also when the source is public by the time it is saved.
    for (const change of [{}, { visibility: 'public' }]) {
      const id = await make(`A draft poster ${Object.keys(change).length}`)
      await update([id], { visibility: 'private' })
      const gen = (await edit(id)).generationId
      if ('visibility' in change) await update([id], change)
      const later = await call('POST', plug('/save'), { generationId: gen, index: 0 })
      assert.equal(later.status, 200, JSON.stringify(later.json))
      await closed(later.json.asset._id)
    }
    // The other way round: public at the edit, private when the candidate is saved.
    const turned = await make('A picture that turns private'), gen = (await edit(turned)).generationId
    await update([turned], { visibility: 'private' })
    await closed((await call('POST', plug('/save'), { generationId: gen, index: 0 })).json.asset._id)
    // A public source makes a public file.
    const open = await make('A public poster')
    assert.equal(await state((await edit(open, { save: true })).assets[0].asset._id), 'public')
  } finally { app.admin.updateProject(pid, { settings }) }
})

test('the project\'s AI budget stops images before the provider is paid, for every caller and without an LLM', async () => {
  await configure({ provider: 'mock', maxImagesPerDay: 0, costPerImageUsd: 0.5 })
  const settings = app.admin.project(pid)!.settings as any
  app.admin.updateProject(pid, { settings: { ...settings, ai: { ...(settings.ai ?? {}), budget: { period: 'day', limitUsd: 0.5 } } } })
  const t = token(['content:read', 'assets:write'])
  const used = async () => (await call('GET', plug('/status'))).json.usage.images
  try {
    const before = await used()
    const first = await call('POST', plug('/generate'), { prompt: 'A budget lighthouse', save: true }, t)
    assert.equal(first.status, 200, JSON.stringify(first.json))
    for (const r of [await call('POST', plug('/generate'), { prompt: 'One lighthouse too many' }, t), await call('POST', plug('/edit'), { assetId: first.json.assets[0].asset._id, operation: 'variation' })]) {
      assert.deepEqual([r.status, r.json.error.code], [402, 'ai_budget_exceeded'], JSON.stringify(r.json))
      assert.ok(r.json.error.hint)
    }
    assert.equal(await used(), before + 1, 'the refused calls made no image')
    const dry = await mcp(t, 'ai_assets_generate_image', { prompt: 'One lighthouse too many', dryRun: true })
    assert.equal(dry.structuredContent.wouldExceedBudget, true, JSON.stringify(dry))
  } finally {
    app.admin.updateProject(pid, { settings })
    await configure({ provider: 'mock', maxImagesPerDay: 0, costPerImageUsd: null })
  }
})

test('images the media library does not take are kept as candidates: the provider was paid', async () => {
  const t = token(['content:read', 'assets:write'])
  const real = app.uploadAsset
  let n = 0
  app.uploadAsset = async function (this: typeof app, ...args: Parameters<typeof real>) {
    if (++n === 2) throw Object.assign(new Error('Disk full'), { status: 507, code: 'storage_full' })
    return real.apply(this, args)
  } as typeof real
  let failed: any
  try { failed = await mcp(t, 'ai_assets_generate_image', { prompt: 'Three red kites over a hill', n: 3 }) } finally { app.uploadAsset = real }
  assert.equal(failed.isError, true, JSON.stringify(failed))
  const err = JSON.parse(failed.content[0].text).error
  assert.match(err.message, /1 of 3 image/)
  assert.equal(err.details.saved.length, 1)
  for (const index of [1, 2]) {
    const kept = await call('POST', plug('/save'), { generationId: err.details.generationId, index }, t)
    assert.equal(kept.status, 200, JSON.stringify(kept.json))
    assert.equal(kept.json.asset.source.prompt, 'Three red kites over a hill')
  }
  // The one that was saved is not saved twice.
  assert.equal((await call('POST', plug('/save'), { generationId: err.details.generationId, index: 0 }, t)).json.asset._id, err.details.saved[0])
})

// ------------------------------------------------------------------------------------------------ SSRF and size guards

test('SSRF guards: provider URLs only from the adapter hosts, https only, private addresses refused', async () => {
  const hosts = ['api.replicate.com', 'replicate.delivery', '*.replicate.delivery']
  assert.ok(http_.hostAllowed('pbxt.replicate.delivery', hosts))
  assert.ok(!http_.hostAllowed('replicate.delivery.evil.com', hosts))
  assert.ok(!http_.hostAllowed('evilreplicate.delivery', hosts))
  for (const url of ['https://169.254.169.254/latest/meta-data', 'https://localhost/x.png', 'http://replicate.delivery/x.png', 'https://user:pw@replicate.delivery/x.png', 'file:///etc/passwd']) {
    assert.throws(() => http_.checkUrl(url, hosts), (e: any) => e.code === 'ai_assets_untrusted_url', url)
  }
  // A Replicate prediction whose output points at the metadata service: refused before any request is made.
  const sent: string[] = []
  http_.setTransportForTests(async (url: string) => {
    sent.push(url)
    return { status: 201, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify({ status: 'succeeded', output: ['https://169.254.169.254/latest/meta-data/iam'] })) }
  })
  await configure({ provider: 'replicate', replicateApiToken: 'r8_test_000000000000000000' })
  const r = await call('POST', plug('/generate'), { prompt: 'Anything at all' })
  http_.setTransportForTests(null)
  assert.equal(r.status, 400)
  assert.equal(r.json.error.code, 'ai_assets_untrusted_url')
  assert.deepEqual(sent, ['https://api.replicate.com/v1/models/black-forest-labs/flux-schnell/predictions'])
  // TES-471: http only on the admin-set gateway's origin; a provider-returned http URL stays refused. Whether a private
  // address may be called is the host's outbound policy (ctx.fetch), not a rule of the plugin.
  assert.ok(http_.checkUrl('http://gateway.internal:8080/v1/images', ['gateway.internal'], ['http://gateway.internal:8080']))
  assert.throws(() => http_.checkUrl('http://gateway.internal:9090/v1/images', ['gateway.internal'], ['http://gateway.internal:8080']), (e: any) => e.code === 'ai_assets_untrusted_url')
  await configure({ provider: 'openai', openaiApiKey: 'sk-test-0000000000000000', openaiBaseUrl: 'http://127.0.0.1:9/v1' })
  const plain = await call('POST', plug('/generate'), { prompt: 'Anything at all' })
  assert.equal(plain.status, 400, JSON.stringify(plain.json))
  assert.equal(plain.json.error.code, 'private_address', 'the host policy refuses it, not the plugin\'s own http rule')
  // An admin-set OpenAI-compatible base URL on a private address hits the core outbound guard at connect time.
  await configure({ provider: 'openai', openaiApiKey: 'sk-test-0000000000000000', openaiBaseUrl: 'https://127.0.0.1:9/v1' })
  const p = await call('POST', plug('/generate'), { prompt: 'Anything at all' })
  assert.equal(p.status, 400)
  assert.equal(p.json.error.code, 'private_address')
  await configure({ provider: 'mock', maxImagesPerDay: 0, openaiBaseUrl: null })
})

test('size and content-type guards on provider results', async () => {
  const opts = { allowedHosts: ['api.example.com'], maxBytes: 1024 }
  http_.setTransportForTests(async () => ({ status: 200, headers: { 'content-type': 'application/json' }, body: Buffer.alloc(4096, 32) }))
  await assert.rejects(http_.providerRequest('https://api.example.com/x', opts), (e: any) => e.code === 'ai_assets_result_too_large')
  // The core guard's own size error maps to the same code.
  http_.setTransportForTests(async () => { const { SepareError } = await import('../src/lib/errors.ts'); throw new SepareError(413, 'too_large', 'Remote response too large') })
  await assert.rejects(http_.providerRequest('https://api.example.com/x', opts), (e: any) => e.code === 'ai_assets_result_too_large')
  http_.setTransportForTests(async () => ({ status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from('<html>') }))
  await assert.rejects(http_.providerRequest('https://api.example.com/x', opts), (e: any) => e.code === 'ai_assets_bad_response')
  const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#fff' } }).png().toBuffer()
  http_.setTransportForTests(async () => ({ status: 200, headers: { 'content-type': 'image/jpeg' }, body: png }))
  await assert.rejects(http_.providerRequest('https://api.example.com/x', { ...opts, expect: 'image' }), (e: any) => /declared image\/jpeg but sent image\/png/.test(e.message))
  http_.setTransportForTests(async () => ({ status: 200, headers: { 'content-type': 'image/svg+xml' }, body: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>') }))
  await assert.rejects(http_.providerRequest('https://api.example.com/x', { ...opts, expect: 'image' }), (e: any) => e.code === 'ai_assets_bad_response')
  http_.setTransportForTests(null)
  assert.throws(() => http_.decodeImage('A'.repeat(4000), 1024, 'X'), (e: any) => e.code === 'ai_assets_result_too_large')
  assert.throws(() => http_.decodeImage(Buffer.from('not an image at all').toString('base64'), 1024, 'X'), (e: any) => e.code === 'ai_assets_bad_response')
  assert.equal(http_.scrub('Bearer sk-abcdefghijklmnop and key sk-proj-abcdefghijklmnopq', []), 'Bearer [redacted] and key [redacted]')
})

// ------------------------------------------------------------------------------------------------ adapters (fake transport)

async function withTransport(handler: (url: string, init: any) => any, fn: () => Promise<void>) {
  const calls: { url: string; init: any }[] = []
  http_.setTransportForTests(async (url: string, init: any) => { calls.push({ url, init }); return handler(url, init) })
  try { await fn() } finally { http_.setTransportForTests(null) }
  return calls
}
const json = (v: unknown, status = 200) => ({ status, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify(v)) })

test('adapters: request shapes and response parsing for OpenAI, Gemini, Stability and Replicate', async () => {
  const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#38f' } }).png().toBuffer()
  const b64 = png.toString('base64')
  const env = (id: string, options: Record<string, unknown>) => providers.providerEnv(providers.PROVIDERS[id], options, { maxBytes: 5 * 1024 * 1024 })
  const req = { prompt: 'A lighthouse', negativePrompt: 'people', style: 'photographic', aspectRatio: '16:9', n: 2 }

  // OpenAI: JSON generations request, base64 results, price table.
  let calls = await withTransport(() => json({ data: [{ b64_json: b64 }, { b64_json: b64 }], usage: { input_tokens: 10, output_tokens: 4000 } }), async () => {
    const r = await providers.PROVIDERS.openai.generate(req, env('openai', { openaiApiKey: 'sk-test-1', quality: 'low' }))
    assert.equal(r.images.length, 2)
    assert.equal(r.costUsd, 0.01)
  })
  assert.equal(calls[0].url, 'https://api.openai.com/v1/images/generations')
  const body = JSON.parse(calls[0].init.body)
  assert.deepEqual({ model: body.model, n: body.n, size: body.size, quality: body.quality }, { model: 'gpt-image-2', n: 2, size: '1792x1008', quality: 'low' })
  assert.match(body.prompt, /Style: Photorealistic/)
  assert.equal(calls[0].init.headers.authorization, 'Bearer sk-test-1')
  assert.equal(openAiSize('gpt-image-1.5', '16:9'), '1536x1024')

  // Gemini: one interaction per image, image found in steps.
  calls = await withTransport(() => json({ steps: [{ type: 'model_output', content: [{ type: 'text', text: 'here' }, { type: 'image', data: b64 }] }] }), async () => {
    const r = await providers.PROVIDERS.gemini.generate(req, env('gemini', { geminiApiKey: 'g-key-123456' }))
    assert.equal(r.images.length, 2)
  })
  assert.equal(calls.length, 2)
  assert.equal(calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/interactions')
  assert.equal(calls[0].init.headers['x-goog-api-key'], 'g-key-123456')
  assert.equal(JSON.parse(calls[0].init.body).response_format.aspect_ratio, '16:9')
  assert.deepEqual(geminiImages({ output_image: { data: 'abc' } }), ['abc'])

  // Stability: multipart with negative prompt and native style preset, CONTENT_FILTERED → rejected.
  calls = await withTransport(() => json({ image: b64, finish_reason: 'SUCCESS', seed: 1 }), async () => {
    const r = await providers.PROVIDERS.stability.generate({ ...req, n: 1, aspectRatio: '4:3' }, env('stability', { stabilityApiKey: 'sk-stab-1' }))
    assert.equal(r.costUsd, 0.03)
    assert.equal(r.aspectRatio, '5:4')
  })
  const mp = Buffer.from(calls[0].init.body).toString('utf8')
  assert.equal(calls[0].url, 'https://api.stability.ai/v2beta/stable-image/generate/core')
  assert.match(mp, /name="negative_prompt"\r\n\r\npeople/)
  assert.match(mp, /name="style_preset"\r\n\r\nphotographic/)
  assert.equal(calls[0].init.headers.accept, 'application/json')
  await withTransport(() => json({ image: b64, finish_reason: 'CONTENT_FILTERED' }), async () => {
    await assert.rejects(providers.PROVIDERS.stability.generate({ ...req, n: 1 }, env('stability', { stabilityApiKey: 'sk-stab-1' })), (e: any) => e.code === 'ai_assets_rejected')
  })

  // Replicate: prediction with Prefer: wait, then the output downloaded from replicate.delivery with auth.
  calls = await withTransport((url) => (url.startsWith('https://api.replicate.com')
    ? json({ status: 'succeeded', output: ['https://pbxt.replicate.delivery/a/out-0.png'] }, 201)
    : { status: 200, headers: { 'content-type': 'image/png' }, body: png }), async () => {
    const r = await providers.PROVIDERS.replicate.generate({ ...req, n: 1 }, env('replicate', { replicateApiToken: 'r8_abc' }))
    assert.equal(r.images[0].mimeType, 'image/png')
  })
  assert.equal(calls[0].init.headers.prefer, 'wait=60')
  assert.equal(JSON.parse(calls[0].init.body).input.num_outputs, 1)
  assert.equal(calls[1].url, 'https://pbxt.replicate.delivery/a/out-0.png')
  assert.equal(calls[1].init.headers.authorization, 'Bearer r8_abc')
})

test('core: asset source keeps prompt and model', () => {
  const out = normalizeAssetFields({ source: { name: 'ai', prompt: '  A cat  ', model: 'gpt-image-2', bogus: 1 } })
  assert.deepEqual(out.source, { name: 'ai', prompt: 'A cat', model: 'gpt-image-2' })
})

test('TES-1030: images the provider was paid for count, also when they are refused', async () => {
  const t = token(['content:read', 'assets:write'])
  const used = async () => (await call('GET', plug('/status'))).json.usage.images
  await configure({ provider: 'mock', maxImagesPerDay: 0, costPerImageUsd: null, maxDownloadMb: 1 })
  const { PROVIDERS } = await imp('lib/providers/index.js').then((m: any) => ({ PROVIDERS: m.PROVIDERS ?? m.providers }))
  const mock = PROVIDERS.mock ?? PROVIDERS.get?.('mock')
  const generate = mock.generate
  try {
    const before = await used()
    mock.generate = async () => ({ images: [{ bytes: new Uint8Array(2 * 1024 * 1024) }], model: 'mock' })
    assert.equal((await call('POST', plug('/generate'), { prompt: 'Too large' }, t)).json.error.code, 'ai_assets_result_too_large')
    mock.generate = async () => ({ images: [{ bytes: new TextEncoder().encode('no picture') }], model: 'mock' })
    assert.equal((await call('POST', plug('/generate'), { prompt: 'Broken' }, t)).json.error.code, 'ai_assets_bad_response')
    assert.equal(await used(), before + 2)
  } finally { mock.generate = generate; await configure({ provider: 'mock', maxImagesPerDay: 0, costPerImageUsd: null, maxDownloadMb: null }) }
})

test('TES-1035: images that wait to be saved make room within the project that holds the most', async () => {
  const { candidates, sweep } = await imp('lib/service.js') as { candidates: Map<string, any>; sweep: () => void }
  const kept = new Map(candidates)
  candidates.clear()
  try {
    const put = (id: string, projectId: string, bytes: number) => { candidates.set(id, { at: Date.now(), projectId, bytes }); sweep() }
    put('quiet', 'p-quiet', 1000)
    for (let i = 0; i < 70; i++) put(`busy-${i}`, 'p-busy', 1000)
    assert.ok(candidates.has('quiet') && !candidates.has('busy-0') && candidates.has('busy-69'))
    for (let i = 0; i < 5; i++) put(`large-${i}`, 'p-large', 80 * 1024 * 1024)
    assert.ok(candidates.has('quiet') && candidates.has('large-4') && !candidates.has('large-0'))
  } finally { candidates.clear(); for (const [k, v] of kept) candidates.set(k, v) }
})
