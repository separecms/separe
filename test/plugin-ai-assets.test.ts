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
import type { LlmProvider, LlmRequest } from '../src/ai/provider.ts'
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
const image = await imp('lib/image.js')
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
async function upload(seed: string) {
  const png = await sharp({ create: { width: 320, height: 200, channels: 3, background: `#${seed.padEnd(6, '0').slice(0, 6)}` } }).png().toBuffer()
  const r = await call('POST', `/p/${pid}/v1/assets/images/production?filename=${seed}.png`, new Uint8Array(png))
  assert.equal(r.status, 201, JSON.stringify(r.json))
  return r.json.document._id as string
}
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
  for (const n of ['ai_assets_status', 'ai_assets_generate_image', 'ai_assets_edit_image', 'ai_assets_describe_image', 'ai_assets_suggest_hotspot']) assert.ok(list.some((x: any) => x.name === n), n)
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
  assert.ok(set && set.tools.includes('ai_assets_describe_image'), JSON.stringify(ctx.toolsets.available))
})

test('TES-551: ai_assets_status reads stored data only (egress: false); the tools that call the provider or the LLM wait in a tainted run', () => {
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
  for (const path of ['/save', '/describe', '/describe/missing', '/hotspot', '/edit']) assert.equal((await call('POST', plug(path), {}, reader)).status, 403, path)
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

/**
 * TES-517 (C5): alt text is the core altText action on the server's LLM. This fake answers it: every string the output
 * schema asks for gets "<text>" in English, "[de] <text>" in German (the task names the language).
 */
function altModel(text = 'A bright disc on a soft gradient background', seen: LlmRequest[] = []): LlmProvider {
  const fill = (s: any, lang: string): unknown => s?.type === 'object' ? Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, fill(v, lang)])) : s?.type === 'string' ? (lang === 'German' ? `[de] ${text}` : text) : null
  return { name: 'fake', model: 'fake-vision', canSeeImages: true, complete: async (req) => {
    seen.push(req)
    const lang = /image in ([A-Za-z]+)/.exec(`${req.system}\n${req.input}`)?.[1] ?? 'English'
    return { output: fill(req.jsonSchema, lang), model: 'fake-vision' }
  } } as LlmProvider
}

test('alt text: single image in every locale, bulk "fill missing" in batches, existing text kept', async () => {
  await configure({ provider: 'mock', maxImagesPerDay: 0 })
  agents(app).setProvider(altModel())
  try {
  const ids = [await upload('aa3311'), await upload('11aa33'), await upload('3311aa')]
  // One image already has English alt text: only German is written for it.
  await call('POST', `/p/${pid}/v1/data/mutate/production`, { mutations: [{ patch: { id: ids[0], set: { altText: 'Kept by a person' } } }] })
  const single = await call('POST', plug('/describe'), { assetId: ids[0] })
  assert.equal(single.status, 200, JSON.stringify(single.json))
  assert.equal(single.json.written, true)
  let d = await getAsset(ids[0])
  assert.equal(d.altText, 'Kept by a person')
  assert.match(d.altTextI18n.de, /^\[de\]/)
  const missing = await call('GET', plug('/missing-alt'))
  const before = missing.json.total
  assert.ok(before >= 2)
  assert.deepEqual(missing.json.locales, ['en', 'de'])
  const b1 = await call('POST', plug('/describe/missing'), { limit: 1 })
  assert.equal(b1.status, 200, JSON.stringify(b1.json))
  assert.equal(b1.json.filled, 1)
  assert.equal(b1.json.remaining, before - 1)
  const b2 = await call('POST', plug('/describe/missing'), { limit: 25 })
  assert.equal(b2.json.remaining, 0)
  d = await getAsset(ids[2])
  assert.equal(d.altText, 'A bright disc on a soft gradient background')
  assert.ok(d.altTextI18n.de)
  assert.equal((await call('GET', plug('/missing-alt'))).json.total, 0)
  // MCP: describe one image as a dry run (nothing written).
  // Alt text runs on the project's AI: a token needs ai:use (which counts while AI is on in the project) and content:write.
  assert.equal((await call('PATCH', `/v1/projects/${pid}/ai`, { enabled: true })).status, 200)
  const t = token(['content:read', 'content:write', 'assets:write', 'ai:use']) // the core altText action needs content:write
  const r = await mcp(t, 'ai_assets_describe_image', { assetId: ids[1], overwrite: true, dryRun: true })
  assert.equal(r.structuredContent?.written, false, JSON.stringify(r))
  assert.equal(r.structuredContent.dryRun, true)
  } finally { agents(app).setProvider(null) }
})

test('alt text needs the server\'s LLM: without one, 409 ai_assets_no_vision with a hint', async () => {
  await configure({ provider: 'mock', maxImagesPerDay: 0 })
  const id = await upload('77ee77')
  const r = await call('POST', plug('/describe'), { assetId: id })
  assert.equal(r.status, 409, JSON.stringify(r.json))
  assert.equal(r.json.error.code, 'ai_assets_no_vision')
  assert.match(r.json.error.hint, /Server admin › AI/)
  assert.equal((await call('GET', plug('/status'))).json.vision.available, false)
})

test('TES-346: the bulk list counts an image as missing alt only when the default locale resolves to nothing', async () => {
  await configure({ provider: 'mock', maxImagesPerDay: 0 })
  const [enOnly, deOnly] = [await upload('5566aa'), await upload('aa5566')]
  // English (the default) only: German falls back to it (separe::imageAlt), so the image is not missing alt text.
  // German only: the default locale resolves to nothing, so it is listed, with the locales describe would write.
  await call('POST', `/p/${pid}/v1/data/mutate/production`, { mutations: [
    { patch: { id: enOnly, set: { altText: 'A teal square' } } },
    { patch: { id: deOnly, set: { altTextI18n: { de: 'Ein blaues Quadrat' } } } },
  ] })
  const m = await call('GET', plug('/missing-alt?limit=200'))
  assert.equal(m.status, 200, JSON.stringify(m.json))
  const ids = m.json.assets.map((a: any) => a._id)
  assert.ok(!ids.includes(enOnly), 'an image with default-locale alt text is not missing')
  assert.deepEqual(m.json.assets.find((a: any) => a._id === deOnly)?.missing, ['en'])
  const q = await call('POST', `/p/${pid}/v1/data/mutate/production`, { mutations: [{ patch: { id: deOnly, set: { altText: 'A blue square' } } }] })
  assert.equal(q.status, 200)
  assert.equal((await call('GET', plug('/missing-alt?limit=200'))).json.assets.some((a: any) => a._id === deOnly), false)
})

test('alt text runs the core altText action once per locale, in the project\'s AI log', async () => {
  const seen: LlmRequest[] = []
  agents(app).setProvider(altModel('Image of a green square', seen))
  try {
    const id = await upload('22cc22')
    const r = await call('POST', plug('/describe'), { assetId: id })
    assert.equal(r.status, 200, JSON.stringify(r.json))
    assert.equal(r.json.model, 'fake-vision')
    assert.equal(seen.length, 2, 'one core action per locale')
    assert.ok(seen.every((q) => q.images?.length === 1))
    const d = await getAsset(id)
    assert.equal(d.altText, 'A green square', '"Image of" is dropped')
    assert.equal(d.altTextI18n.de, '[de] Image of a green square')
    // The one AI usage view: the calls are in the project's AI log as plugin:ai-assets.
    const usage = await call('GET', `/v1/projects/${pid}/ai/usage`)
    assert.equal(usage.status, 200, JSON.stringify(usage.json))
    assert.ok(usage.json.byFeature.some((f: any) => f.feature === 'plugin:ai-assets'), JSON.stringify(usage.json.byFeature))
  } finally { agents(app).setProvider(null) }
})

// ------------------------------------------------------------------------------------------------ hotspot

test('hotspot validation: clamps into the image, rejects non-numbers', () => {
  assert.deepEqual(image.validateHotspot({ x: 0.5, y: 0.5, width: 0.4, height: 0.3 }), { x: 0.5, y: 0.5, width: 0.4, height: 0.3 })
  const edge = image.validateHotspot({ x: 0.9, y: 1.4, width: 0.8, height: 2 })
  assert.equal(edge.x, 0.9)
  assert.equal(edge.y, 1)
  assert.ok(Math.abs(edge.width - 0.2) < 1e-9, 'the box is shrunk to stay inside the image')
  assert.equal(edge.height, 0.05)
  assert.equal(image.validateHotspot({ x: '0.25', y: 0.75 }).x, 0.25)
  assert.throws(() => image.validateHotspot({ x: 'left', y: 0.5 }), (e: any) => e.code === 'ai_assets_invalid_hotspot')
  assert.throws(() => image.validateHotspot(null), (e: any) => e.code === 'ai_assets_invalid_hotspot')
})

test('suggest hotspot: finds the subject, saves the default hotspot, dry run and model fallback', async () => {
  // A mock image with its bright subject disc in a known place.
  const g = await call('POST', plug('/generate'), { prompt: 'Hotspot subject', save: true })
  const id = g.json.assets[0].asset._id
  const dry = await call('POST', plug('/hotspot'), { assetId: id, dryRun: true })
  assert.equal(dry.status, 200, JSON.stringify(dry.json))
  assert.equal(dry.json.written, false)
  assert.equal((await getAsset(id)).hotspot ?? null, null)
  const r = await call('POST', plug('/hotspot'), { assetId: id, method: 'saliency' })
  assert.equal(r.json.method, 'saliency')
  const doc = await getAsset(id)
  assert.deepEqual(doc.hotspot, r.json.hotspot)
  for (const k of ['x', 'y', 'width', 'height']) assert.ok(doc.hotspot[k] >= 0 && doc.hotspot[k] <= 1)
  const { subject } = await image.mockImage('Hotspot subject|none|0', '1:1') // where the mock drew the subject disc
  assert.ok(Math.abs(doc.hotspot.x - subject.x) < 0.12 && Math.abs(doc.hotspot.y - subject.y) < 0.12, `hotspot ${JSON.stringify(doc.hotspot)} near ${JSON.stringify(subject)}`)
  // A model that returns garbage: method "ai" fails, "auto" falls back to the local method.
  agents(app).setProvider({ name: 'fake', model: 'bad', complete: async () => ({ output: { subject: 'x', x: 'left', y: 2, width: 1, height: 1 } }) })
  try {
    const bad = await call('POST', plug('/hotspot'), { assetId: id, method: 'ai' })
    assert.equal(bad.json.error.code, 'ai_assets_invalid_hotspot')
    const auto = await call('POST', plug('/hotspot'), { assetId: id })
    assert.equal(auto.json.method, 'saliency')
    assert.equal(auto.json.fallback, true)
  } finally { agents(app).setProvider(null) }
  // MCP
  const t = token(['content:read', 'assets:write'])
  const m = await mcp(t, 'ai_assets_suggest_hotspot', { assetId: id, dryRun: true })
  assert.equal(m.structuredContent.dryRun, true)
})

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
  agents(app).setProvider(altModel())
  try {
    const noAiToken = token(['content:read', 'assets:write'])
    const noAi = (await call('GET', plug('/status'), undefined, noAiToken)).json.edit
    assert.deepEqual([noAi.available, noAi.canUseAi], [false, false])
    // The server enforces it too, on the route and the tool.
    const r1 = await call('POST', plug('/edit'), { assetId: m.structuredContent.newId, operation: 'variation' }, noAiToken)
    assert.deepEqual([r1.status, r1.json.error.code], [403, 'ai_forbidden'])
    assert.equal((await mcp(noAiToken, 'ai_assets_edit_image', { assetId: m.structuredContent.newId, operation: 'variation' })).isError, true)
    assert.equal((await call('GET', plug('/status'), undefined, token(['content:read', 'assets:write', 'ai:use']))).json.edit.available, true)
  } finally { agents(app).setProvider(null) }
  // With the AI module off, nobody edits with AI.
  const ps = app.admin.project(pid)!.settings as any
  app.admin.updateProject(pid, { settings: { ...ps, modules: { ...(ps.modules ?? {}), ai: false } } })
  try {
    assert.equal((await call('GET', plug('/status'))).json.edit.available, false)
    const off = await call('POST', plug('/edit'), { assetId: m.structuredContent.newId, operation: 'variation' })
    assert.deepEqual([off.status, off.json.error.code], [403, 'ai_disabled'])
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

// ------------------------------------------------------------------------------------------------ tags (TES-549)

/** The server's LLM for tags: answers the tag schema with `tags` (and records what it was asked). */
function tagModel(tags: string[], seen: LlmRequest[] = []): LlmProvider {
  return { name: 'fake', model: 'fake-vision', canSeeImages: true, complete: async (req) => {
    seen.push(req)
    return { output: { tags }, model: 'fake-vision', usage: { inputTokens: 900, outputTokens: 20, costUsd: 0.002 } }
  } } as LlmProvider
}
const tagsOf = async (id: string) => (await getAsset(id)).tags ?? []
const settle = async () => { await app.plugins.idle(); await app.plugins.runDueJobs(Date.now() + 1000); await app.plugins.idle() }

test('AI tags: suggestions wait for an editor (accept some, dismiss the rest), apply writes at once, dryRun stores nothing', async () => {
  await configure({ provider: 'mock', maxImagesPerDay: 0, maxTags: 4 })
  const seen: LlmRequest[] = []
  agents(app).setProvider(tagModel(['Harbour', '#boats', 'harbour', 'blue sky', 'sunset', 'gulls', 'x'.repeat(60)], seen))
  try {
    const id = await upload('1f6fa8')
    await call('POST', `/p/${pid}/v1/data/mutate/production`, { mutations: [{ patch: { id, set: { tags: ['Boats'] } } }] })
    const dry = await call('POST', plug('/tags'), { assetId: id, dryRun: true })
    assert.equal(dry.status, 200, JSON.stringify(dry.json))
    assert.deepEqual(dry.json.suggested, ['harbour', 'blue sky', 'sunset', 'gulls'], 'clean, distinct, new, at most maxTags')
    assert.equal((await call('GET', plug(`/tags?assetId=${id}`))).json.suggestion, null, 'a dry run stores nothing')
    // The prompt asks for what is visible and never to identify people; the image is sent once, as a small JPEG.
    assert.equal(seen[0].images?.length, 1)
    assert.match(seen[0].input, /Never identify people/)
    assert.match(seen[0].input, /in English/)
    assert.match(seen[0].input, /already has these tags; do not repeat them: boats/)

    const r = await call('POST', plug('/tags'), { assetId: id })
    assert.deepEqual([r.json.applied, r.json.suggested.length], [false, 4])
    assert.deepEqual(await tagsOf(id), ['Boats'], 'a suggestion is not written')
    const pending = await call('GET', plug('/tags'))
    assert.deepEqual(pending.json.assets.map((a: any) => [a.assetId, a.tags.length]), [[id, 4]])
    const acc = await call('POST', plug('/tags/accept'), { assetId: id, tags: ['harbour', 'sunset'] })
    assert.equal(acc.status, 200, JSON.stringify(acc.json))
    assert.deepEqual(await tagsOf(id), ['Boats', 'harbour', 'sunset'])
    assert.deepEqual(acc.json.pending, ['blue sky', 'gulls'])
    const dis = await call('POST', plug('/tags/dismiss'), { assetId: id })
    assert.deepEqual(dis.json.dismissed, ['blue sky', 'gulls'])
    assert.equal((await call('GET', plug(`/tags?assetId=${id}`))).json.suggestion, null)

    // apply: added to the image's tags at once (no suggestion left).
    const ap = await call('POST', plug('/tags'), { assetId: id, apply: true })
    assert.equal(ap.json.applied, true)
    assert.deepEqual(await tagsOf(id), ['Boats', 'harbour', 'sunset', 'blue sky', 'gulls'])
    // Every call is in the project's AI log (plugin:ai-assets); the daily counter has them.
    const usage = await call('GET', `/v1/projects/${pid}/ai/usage`)
    assert.ok(usage.json.byFeature.some((f: any) => f.feature === 'plugin:ai-assets'))
    assert.ok((await call('GET', plug('/status'))).json.usage.tags >= 3)
    // MCP: suggest and the waiting list; listed with assets:write.
    const t = token(['content:read', 'content:write', 'assets:write', 'ai:use'])
    assert.ok((await toolNames(t)).includes('ai_assets_suggest_tags'))
    const m = await mcp(t, 'ai_assets_suggest_tags', { assetId: id, dryRun: true })
    assert.equal(m.structuredContent?.dryRun, true, JSON.stringify(m))
    const list = await mcp(t, 'ai_assets_suggest_tags', { pending: true })
    assert.equal(list.structuredContent.total, 0)
  } finally { agents(app).setProvider(null) }
})

test('AI tags on upload: off by default; "suggest" runs a background job as the uploader; "apply" writes the tags', async () => {
  agents(app).setProvider(tagModel(['meadow', 'flowers']))
  try {
    await configure({ provider: 'mock', maxImagesPerDay: 0, uploadTags: 'off' })
    const off = await upload('0a0b0c')
    await settle()
    assert.equal((await call('GET', plug(`/tags?assetId=${off}`))).json.suggestion, null, 'off: nothing happens')

    await configure({ provider: 'mock', maxImagesPerDay: 0, uploadTags: 'suggest' })
    const sug = await upload('0c0b0a')
    await settle()
    const s = (await call('GET', plug(`/tags?assetId=${sug}`))).json.suggestion
    assert.deepEqual([s?.tags, s?.source], [['meadow', 'flowers'], 'upload'])
    assert.deepEqual(await tagsOf(sug), [])

    await configure({ provider: 'mock', maxImagesPerDay: 0, uploadTags: 'apply' })
    const ap = await upload('a0b0c0')
    await settle()
    assert.deepEqual(await tagsOf(ap), ['meadow', 'flowers'])
    // Generated images (the plugin's own uploads) do not trigger it.
    const g = await call('POST', plug('/generate'), { prompt: 'Not tagged by the hook', save: true })
    await settle()
    assert.deepEqual(await tagsOf(g.json.assets[0].asset._id), ['ai-generated'])
  } finally { agents(app).setProvider(null); await configure({ provider: 'mock', maxImagesPerDay: 0, uploadTags: 'off' }) }
})

test('AI tags: denials (private dataset until privateMedia, no ai:use, the budget, assets:write)', async () => {
  await configure({ provider: 'mock', maxImagesPerDay: 0 })
  const seen: LlmRequest[] = []
  agents(app).setProvider(tagModel(['secret plans'], seen))
  try {
    if (!app.admin.datasets(pid).some((d) => d.name === 'vault')) app.admin.createDataset(pid, 'vault', 'private')
    const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#123456' } }).png().toBuffer()
    const up = await call('POST', `/p/${pid}/v1/assets/images/vault?filename=vault.png`, new Uint8Array(png))
    assert.equal(up.status, 201, JSON.stringify(up.json))
    const id = up.json.document._id
    const r = await call('POST', `${plug('/tags')}?dataset=vault`, { assetId: id })
    assert.deepEqual([r.status, r.json.error?.code, seen.length], [403, 'ai_private_media', 0])
    assert.match(r.json.error.hint, /privateMedia/)
    assert.equal((await call('GET', `${plug('/status')}?dataset=vault`)).json.tags.allowed, false)
    assert.equal((await call('PATCH', `/v1/projects/${pid}/ai`, { privateMedia: true })).status, 200)
    try {
      const ok = await call('POST', `${plug('/tags')}?dataset=vault`, { assetId: id })
      assert.equal(ok.status, 200, JSON.stringify(ok.json))
    } finally { await call('PATCH', `/v1/projects/${pid}/ai`, { privateMedia: false }) }

    const pub = await upload('fe0001')
    const noAi = await mcp(token(['content:read', 'content:write', 'assets:write']), 'ai_assets_suggest_tags', { assetId: pub })
    assert.equal(noAi.isError, true)
    assert.match(JSON.stringify(noAi), /ai_forbidden/)
    const ro = await mcp(token(['content:read', 'ai:use']), 'ai_assets_suggest_tags', { assetId: pub })
    assert.equal(ro.isError, true)
    // The budget: spent beyond the limit → 402 ai_budget_exceeded (the reason, not "no vision model").
    assert.equal((await call('PATCH', `/v1/projects/${pid}/ai`, { budget: { limitUsd: 0.01, period: 'day' } })).status, 200) // the tag calls above cost 0.002 each
    try {
      const over = await call('POST', plug('/tags'), { assetId: pub })
      assert.deepEqual([over.status, over.json.error?.code], [402, 'ai_budget_exceeded'])
    } finally { await call('PATCH', `/v1/projects/${pid}/ai`, { budget: null }) }
  } finally { agents(app).setProvider(null) }
})

// ------------------------------------------------------------------------------------------------ review fixes (2026-11-22)

test('review 1: no path sends an image of a private dataset without privateMedia: alt text, AI focal point, edits, tags', async () => {
  await configure({ provider: 'mock', maxImagesPerDay: 0 })
  const seen: LlmRequest[] = []
  agents(app).setProvider({ name: 'fake', model: 'fake-vision', canSeeImages: true, complete: async (req: LlmRequest) => {
    seen.push(req)
    return { output: { tags: ['x'], subject: 's', x: 0.5, y: 0.5, width: 0.3, height: 0.3, altText: 'An image' }, model: 'fake-vision' }
  } } as LlmProvider)
  try {
    if (!app.admin.datasets(pid).some((d) => d.name === 'vault')) app.admin.createDataset(pid, 'vault', 'private')
    const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#654321' } }).png().toBuffer()
    const up = await call('POST', `/p/${pid}/v1/assets/images/vault?filename=v2.png`, new Uint8Array(png))
    assert.ok(up.status === 201 || up.status === 200, JSON.stringify(up.json))
    const id = up.json.document._id
    const q = '?dataset=vault'
    for (const [path, body] of [['/describe', { assetId: id }], ['/hotspot', { assetId: id, method: 'ai' }], ['/edit', { assetId: id, operation: 'variation' }], ['/tags', { assetId: id }]] as const) {
      const r = await call('POST', `${plug(path)}${q}`, body)
      assert.deepEqual([path, r.status, r.json.error?.code], [path, 403, 'ai_private_media'])
    }
    assert.equal(seen.length, 0, 'nothing reached a model')
    // auto: the local method, which sends nothing; saliency as asked.
    const auto = await call('POST', `${plug('/hotspot')}${q}`, { assetId: id, dryRun: true })
    assert.deepEqual([auto.status, auto.json.method, seen.length], [200, 'saliency', 0])
    const st = (await call('GET', `${plug('/status')}${q}`)).json
    assert.deepEqual(st.media, { allowed: false, privateDataset: true })
    // With privateMedia, every path sends again.
    assert.equal((await call('PATCH', `/v1/projects/${pid}/ai`, { privateMedia: true })).status, 200)
    try {
      assert.equal((await call('POST', `${plug('/hotspot')}${q}`, { assetId: id, method: 'ai', dryRun: true })).status, 200)
      assert.equal((await call('POST', `${plug('/tags')}${q}`, { assetId: id, dryRun: true })).status, 200)
      assert.equal(seen.length, 2)
    } finally { await call('PATCH', `/v1/projects/${pid}/ai`, { privateMedia: false }) }
  } finally { agents(app).setProvider(null) }
})

test('review 4: 105 uploads with tags applied: background jobs keep their own rate (deferred, never failed), all get tagged, the uploader is never rate limited', async () => {
  let calls = 0
  const perTick: number[] = []
  agents(app).setProvider({ name: 'fake', model: 'fake-vision', canSeeImages: true, complete: async () => { calls++; return { output: { tags: ['meadow'] }, model: 'fake-vision' } } } as LlmProvider)
  const lim = agents(app).limiter
  let clock = Date.now() + 3600_000 // a fresh hour for every limiter key
  lim.now = () => clock
  try {
    await configure({ provider: 'mock', maxImagesPerDay: 0, uploadTags: 'apply', maxAutoTagsPerDay: 0 })
    const ids: string[] = []
    for (let i = 0; i < 105; i++) {
      const png = await sharp({ create: { width: 24, height: 24, channels: 3, background: { r: i, g: 77, b: 200 - i } } }).png().toBuffer()
      const u = await call('POST', `/p/${pid}/v1/assets/images/production?filename=bulk${i}.png`, new Uint8Array(png))
      assert.equal(u.status, 201, JSON.stringify(u.json))
      ids.push(u.json.document._id)
    }
    await app.plugins.idle()
    for (let tick = 0; tick < 40; tick++) {
      const before = calls
      // Several worker ticks within one minute, then the next minute.
      for (let k = 0; k < 3; k++) { await app.plugins.runDueJobs(clock + 1000, { wait: true }); await app.plugins.idle() }
      perTick.push(calls - before)
      if (tick === 0) {
        // The uploader's own AI call right after the bulk upload: its slot is untouched by the jobs.
        const mine = await call('POST', plug('/tags'), { assetId: ids[0], dryRun: true })
        assert.equal(mine.status, 200, JSON.stringify(mine.json))
      }
      const rows = app.plugins.jobStore.list(pid, 'ai-assets', { limit: 500 }).filter((r: any) => ids.includes(JSON.parse(r.payload).assetId))
      if (rows.every((r: any) => r.status === 'done')) break
      clock += 61_000
    }
    assert.ok(perTick.every((n) => n <= agents(app).jobActionLimit + 1), JSON.stringify(perTick)) // + the uploader's own call
    const rows = app.plugins.jobStore.list(pid, 'ai-assets', { limit: 500 }).filter((r: any) => ids.includes(JSON.parse(r.payload).assetId))
    assert.equal(rows.length, 105)
    assert.deepEqual([...new Set(rows.map((r: any) => r.status))], ['done'])
    assert.equal(Math.max(...rows.map((r: any) => Number(r.attempts))), 1, 'a deferral never counts an attempt')
    for (const id of [ids[0], ids[52], ids[104]]) assert.deepEqual(await tagsOf(id), ['meadow'])
  } finally {
    lim.now = () => Date.now()
    agents(app).setProvider(null)
    await configure({ provider: 'mock', maxImagesPerDay: 0, uploadTags: 'off' })
  }
})

test('review 4: maxAutoTagsPerDay caps automatic tags; the rest wait for the next UTC day without failing', async () => {
  agents(app).setProvider({ name: 'fake', model: 'fake-vision', canSeeImages: true, complete: async () => ({ output: { tags: ['capped'] }, model: 'fake-vision' }) } as LlmProvider)
  const lim = agents(app).limiter
  lim.now = () => Date.now() + 7200_000
  try {
    await configure({ provider: 'mock', maxImagesPerDay: 0, uploadTags: 'apply', maxAutoTagsPerDay: 3 })
    const used = (await call('GET', plug('/status'))).json.usage.autoTags as number
    await configure({ provider: 'mock', maxImagesPerDay: 0, uploadTags: 'apply', maxAutoTagsPerDay: used + 3 })
    const ids: string[] = []
    for (let i = 0; i < 5; i++) {
      const png = await sharp({ create: { width: 20, height: 20, channels: 3, background: { r: 9, g: i * 40, b: 9 } } }).png().toBuffer()
      ids.push((await call('POST', `/p/${pid}/v1/assets/images/production?filename=cap${i}.png`, new Uint8Array(png))).json.document._id)
    }
    await settle()
    const rows = app.plugins.jobStore.list(pid, 'ai-assets', { limit: 500 }).filter((r: any) => ids.includes(JSON.parse(r.payload).assetId))
    assert.deepEqual(rows.map((r: any) => r.status).sort(), ['done', 'done', 'done', 'pending', 'pending'])
    const waiting = rows.filter((r: any) => r.status === 'pending')
    assert.ok(waiting.every((r: any) => Number(r.attempts) === 0 && r.next_attempt_at > new Date().toISOString().slice(0, 10)), JSON.stringify(waiting.map((r: any) => [r.attempts, r.next_attempt_at])))
    assert.equal((await call('GET', plug('/status'))).json.usage.autoTags, used + 3)
  } finally {
    lim.now = () => Date.now()
    agents(app).setProvider(null)
    await configure({ provider: 'mock', maxImagesPerDay: 0, uploadTags: 'off' })
  }
})
