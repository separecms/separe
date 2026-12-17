// 0.21 (WS-W): plugins installed and configured from Server admin, and Server admin › AI.
//  - install and uninstall a bundled plugin at runtime: its routes and MCP tools appear and go;
//    hooks of an unloaded plugin stop; an unclean unload (setup without cleanup) reports that a restart finishes it;
//  - the config file wins (409 plugin_installed_by_config, config keys locked in the options);
//  - instance options with sealed secrets that are never returned (API, audit log, project view);
//  - Server admin › AI: precedence (env lock 409, stored, none), test connection against a mock, reload without a restart;
//  - permission denials (project admin, organization administrator, organization token, project token) and the MCP tools.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-automation-secrets-0123'
process.env.NODE_ENV = 'test' // the AI Assets mock provider is test-only
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type AddressInfo } from 'node:net'
import { createServer as createHttpServer } from 'node:http'
import { securityHarness } from './security-helpers.ts'
import { hashPassword } from '../src/auth/password.ts'
import { App } from '../src/server/context.ts'
import { loadConfig } from '../src/config.ts'
import { agents } from '../src/agent/index.ts'
import { bundledPlugin } from '../src/plugins/builtin.ts'
void createServer

// ------------------------------------------------------------------------------------------------ an OpenAI-compatible mock
const seen: { auth: string; body: any }[] = []
const llm = createHttpServer((req, res) => {
  let raw = ''
  req.on('data', (c) => { raw += c })
  req.on('end', () => {
    res.setHeader('content-type', 'application/json')
    const auth = String(req.headers.authorization ?? '')
    seen.push({ auth, body: raw ? JSON.parse(raw) : null })
    if (req.url !== '/v1/chat/completions') { res.statusCode = 404; res.end('{"error":{"message":"no such route"}}'); return }
    if (auth !== 'Bearer sk-good-key-0123456789') { res.statusCode = 401; res.end('{"error":{"message":"Incorrect API key provided"}}'); return }
    res.end(JSON.stringify({ model: 'mock-llm-1', choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 3 } }))
  })
})
await new Promise<void>((r) => llm.listen(0, '127.0.0.1', () => r()))
const LLM_URL = `http://127.0.0.1:${(llm.address() as AddressInfo).port}/v1`

const h = await securityHarness({ publicUrl: 'http://localhost:4498' })
const { app, call, pid } = h
/** 0.121 (DUP-9): plugin options in-process; over HTTP the settings pages are the one write path (test/plugin-settings.test.ts). */
const putOptions = (name: string, options: Record<string, unknown>): { status: number; json: any; text: string } => {
  let r: { status: number; json: any }
  try { r = { status: 200, json: { plugin: app.plugins.configure(pid, name, { options }) } } } catch (e: any) { r = { status: e.status ?? 500, json: e.toJSON?.() ?? { error: { message: String(e) } } } }
  return { ...r, text: JSON.stringify(r.json) }
}
after(() => { llm.close(); h.cleanup() })

let rpcId = 0
const rpc = async (token: string, method: string, params?: unknown) => (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpcId, method, params } })).json
const tool = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await rpc(token, 'tools/call', { name, arguments: args })
  if (r.error) return { ok: false, data: r.error }
  const parsed = JSON.parse(r.result.content[0].text)
  return { ok: !r.result.isError, data: r.result.isError ? parsed.error : parsed }
}
/**
 * TES-856: the owner approves a held call (a project's call in Tasks, one held outside projects in the server's
 * Approvals); the result of the call that then ran, from the store (Tasks redacts error codes).
 */
async function approve(approval: { id: string; scope: string; project?: string }): Promise<any> {
  const d = approval.scope === 'project'
    ? await call('POST', `/v1/projects/${approval.project}/tasks/decide`, { body: { ids: [`call:${approval.id}`], decision: 'approve' } })
    : await call('POST', `/v1/instance/approvals/${approval.id}/decide`, { body: { decision: 'approve' } })
  assert.equal(d.status, 200, d.text)
  const r = agents(app).credentials.approval(approval.id)!
  assert.equal(r.status, 'approved', JSON.stringify(r.result))
  return r.result
}
const toolNames = async (token: string, project?: string) => ((await rpc(token, 'tools/list', project ? { _meta: { project } } : undefined)).result.tools as { name: string }[]).map((t) => t.name)
const catalogEntry = async (name: string) => (await call('GET', '/v1/plugins/catalog')).json.plugins.find((p: any) => p.name === name)

test('bundled plugins are offered for install, from their manifest, with no absolute paths', async () => {
  const e = await catalogEntry('ai-assets')
  assert.equal(e.origin, 'bundled')
  assert.equal(e.sourceLabel, 'Bundled with Separe')
  assert.equal(e.firstParty, true)
  assert.deepEqual(e.install, { installed: false, installable: true, uninstallable: false, reason: null, restartNeeded: null })
  assert.ok(e.tools.some((t: any) => t.name === 'ai_assets_generate_image' && t.title === 'Generate images'))
  assert.equal(e.network.purposes['api.openai.com'].startsWith('OpenAI'), true)
  assert.equal(e.llm, 'optional')
  assert.deepEqual(e.author, { name: 'Jan Horecny', url: 'https://github.com/separecms/separe' })
  const cat = await call('GET', '/v1/plugins/catalog')
  assert.ok(!cat.text.includes(process.cwd()), 'no absolute paths in the catalog')
  const d = await call('GET', '/v1/instance/plugins/ai-assets')
  assert.equal(d.status, 200, d.text)
  assert.match(d.json.readme, /image/i)
  assert.ok(!/^# /.test(d.json.readme), 'the title heading is left out')
  assert.ok(d.json.optionsSchema.some((f: any) => f.name === 'openaiApiKey'))
  assert.equal(d.json.options, null, 'not installed: no instance options yet')
  const readme = await call('GET', '/v1/plugins/ai-assets/readme', { token: await h.token(['content:read']) })
  assert.equal(readme.status, 200, 'any signed-in principal reads the README')
})

test('install at runtime: dry run previews; routes and MCP tools appear without a restart; uninstall removes them', async () => {
  // Before: no route, no tools. (TES-517: AI Assets is the bundled optional plugin since AI Assist joined the AI module.)
  assert.equal((await call('GET', `/plugins/ai-assets/${pid}/status`)).json.error.message, 'No plugin "ai-assets" is installed')
  const dry = await call('POST', '/v1/instance/plugins/ai-assets/install', { body: { dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.deepEqual(dry.json.preview.permissions.sort(), ['ai:use', 'assets:write', 'content:publish', 'content:read']) // TES-547: AI edits (ai:use), saved as a new version (content:publish)
  assert.equal(app.plugins.plugins.has('ai-assets'), false, 'a dry run installs nothing')

  const r = await call('POST', '/v1/instance/plugins/ai-assets/install')
  assert.equal(r.status, 201, r.text)
  assert.equal(r.json.plugin.origin, 'admin')
  assert.equal(r.json.plugin.sourceLabel, 'Installed in Server admin')
  assert.equal(r.json.plugin.install.uninstallable, true)
  assert.equal((await call('POST', '/v1/instance/plugins/ai-assets/install')).json.changed, false, 'idempotent')
  // Off by default in projects (defaultEnabled false); a project admin turns it on.
  assert.equal((await call('GET', `/plugins/ai-assets/${pid}/status`)).json.error.code, 'plugin_disabled')
  assert.equal((await call('PUT', '/v1/instance/plugins/ai-assets/settings/provider', { body: { values: { provider: 'mock' } } })).status, 200)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { 'ai-assets': true } } })).status, 200)
  const status = await call('GET', `/plugins/ai-assets/${pid}/status`)
  assert.equal(status.status, 200, status.text)
  const pat = (await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'plugin agent' } })).json.secret as string
  assert.ok((await toolNames(pat, pid)).includes('ai_assets_status'), 'its MCP tools are offered')
  const audit = JSON.stringify(app.admin.db.prepare("SELECT * FROM audit_log WHERE action LIKE 'instance.plugin_%'").all())
  assert.match(audit, /instance\.plugin_installed/)

  const un = await call('POST', '/v1/instance/plugins/ai-assets/uninstall')
  assert.equal(un.status, 200, un.text)
  assert.deepEqual([un.json.uninstalled, un.json.clean, un.json.restartRecommended], [true, true, false])
  assert.equal((await call('GET', `/plugins/ai-assets/${pid}/status`)).status, 404)
  assert.ok(!(await toolNames(pat, pid)).includes('ai_assets_status'), 'its tools are gone')
  const after = await catalogEntry('ai-assets')
  assert.equal(after.origin, 'bundled')
  assert.equal(after.install.installable, true)
  assert.equal((await call('POST', '/v1/instance/plugins/ai-assets/uninstall')).json.error.code, 'plugin_not_installed')
})

test('only bundled plugins: arbitrary names, built-ins and plugins from the config are refused with a hint', async () => {
  const unknown = await call('POST', '/v1/instance/plugins/left-pad/install')
  assert.equal(unknown.status, 404)
  assert.equal(unknown.json.error.code, 'plugin_not_bundled')
  assert.match(unknown.json.error.hint, /separe\.config/)
  for (const path of ['/v1/instance/plugins/..%2F..%2Fetc/install', '/v1/instance/plugins/%2Ftmp%2Fx/install']) assert.ok([404, 400].includes((await call('POST', path)).status))
})

test('the config file wins: a bundled plugin it loads is "from separe.config", cannot be installed or uninstalled here, and its keys are locked', async () => {
  const h2 = await securityHarness({ publicUrl: 'http://localhost:4499' }, { plugins: [{ use: bundledPlugin('ai-assets')!.module, options: { provider: 'mock', maxImagesPerDay: 7 } }] })
  try {
    const e = (await h2.call('GET', '/v1/plugins/catalog')).json.plugins.find((p: any) => p.name === 'ai-assets')
    assert.equal(e.origin, 'config')
    assert.equal(e.sourceLabel, 'Bundled with Separe · from separe.config')
    assert.equal(e.source, 'bundled:ai-assets')
    assert.match(e.install.reason, /separe\.config/)
    for (const op of ['install', 'uninstall']) {
      const r = await h2.call('POST', `/v1/instance/plugins/ai-assets/${op}`)
      assert.equal(r.status, 409, r.text)
      assert.equal(r.json.error.code, 'plugin_installed_by_config')
    }
    const view = (await h2.call('GET', '/v1/instance/plugins/ai-assets')).json.options
    // TES-517 (C12): Admin shows only the instance-only options; maxImagesPerDay from the config entry is every project's default.
    assert.deepEqual(view.lockedByConfig.sort(), ['provider'])
    assert.ok(view.perProject.includes('maxImagesPerDay'))
    const locked = await h2.call('PUT', '/v1/instance/plugins/ai-assets/settings/provider', { body: { values: { provider: 'openai' } } })
    assert.equal(locked.status, 422)
    assert.equal(locked.json.error.code, 'plugin_option_set_by_config')
    assert.deepEqual((await h2.call('GET', '/v1/instance/plugins/ai-assets/settings/provider')).json.locked.provider.source, 'config')
    // Sent back unchanged, locked keys are fine (forms send every value); other keys are stored.
    assert.equal((await h2.call('PUT', '/v1/instance/plugins/ai-assets/settings/provider', { body: { values: { provider: 'mock' } } })).status, 200)
    const ok = await h2.call('PUT', '/v1/instance/plugins/ai-assets/settings/cost', { body: { values: { maxDownloadMb: 12 } } })
    assert.equal(ok.status, 200, ok.text)
    assert.equal(ok.json.values.maxDownloadMb, 12)
    // A project option is not on any instance page (each project sets it).
    const perProject = await h2.call('PUT', '/v1/instance/plugins/ai-assets/settings/cost', { body: { values: { maxCandidates: 2 } } })
    assert.equal(perProject.status, 422)
    assert.equal(perProject.json.error.code, 'invalid_options')
    // A stored install of the same name does not load a second copy at the next start.
    const r = await h2.call('GET', `/plugins/ai-assets/${h2.pid}/status`)
    assert.ok([200, 404].includes(r.status))
  } finally { h2.cleanup() }
})

test('instance options: secrets are sealed, never returned (API, audit log, project view) and reach the plugin; projects cannot override instance-only options', async () => {
  assert.equal((await call('POST', '/v1/instance/plugins/ai-assets/install')).status, 201)
  const KEY = 'sk-instance-secret-abcdef0123456789'
  const put = await call('PUT', '/v1/instance/plugins/ai-assets/settings/provider', { body: { values: { provider: 'openai', openaiApiKey: KEY } } })
  assert.equal(put.status, 200, put.text)
  assert.deepEqual(put.json.secrets.openaiApiKey, { set: true, hint: 'sk-i…6789', updatedAt: put.json.secrets.openaiApiKey.updatedAt, source: 'instance' })
  assert.equal(put.json.values.provider, 'openai')
  assert.equal((await call('PUT', '/v1/instance/plugins/ai-assets/settings/cost', { body: { values: { maxDownloadMb: 10 } } })).status, 200)
  for (const r of [put, await call('GET', '/v1/instance/plugins/ai-assets'), await call('GET', '/v1/instance/plugins/ai-assets/settings/provider'), await call('GET', `/v1/projects/${pid}/plugins`), await call('GET', '/v1/plugins/catalog')]) {
    assert.ok(!r.text.includes(KEY), 'the key is never returned')
  }
  const row = JSON.stringify(app.admin.db.prepare("SELECT value FROM meta WHERE key = 'instance.plugin-settings'").get())
  assert.ok(!row.includes(KEY) && row.includes('enc:v1:'), 'sealed at rest')
  assert.ok(!JSON.stringify(app.admin.db.prepare('SELECT * FROM audit_log').all()).includes(KEY), 'not in the audit log')
  // The plugin sees it: enabled in the project, the provider has a key.
  await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { 'ai-assets': true } } })
  const st = await call('GET', `/plugins/ai-assets/${pid}/status`)
  assert.equal(st.json.provider.id, 'openai')
  assert.equal(st.json.providers.find((p: any) => p.id === 'openai').keySet, true)
  // TES-466: the project view leaves the instance-only options out (the provider, its key, the size cap), so website
  // tokens with content:read never see them; it names them in instanceOnlyOptions.
  const proj = (await call('GET', `/v1/projects/${pid}/plugins/ai-assets`)).json.plugin
  assert.equal(proj.secrets.openaiApiKey, undefined)
  assert.equal(proj.options.provider, undefined)
  assert.equal(proj.options.maxDownloadMb, undefined)
  assert.ok(proj.instanceOnlyOptions.includes('maxDownloadMb') && proj.instanceOnlyOptions.includes('openaiApiKey'))
  const reader = await h.token(['content:read'])
  const website = await call('GET', `/v1/projects/${pid}/plugins`, { token: reader })
  assert.equal(website.status, 200, website.text)
  const seen = website.json.plugins.find((p: any) => p.name === 'ai-assets')
  assert.ok(seen && seen.options.provider === undefined && seen.secrets.openaiApiKey === undefined, 'a website token reads no instance options')
  const only = await putOptions('ai-assets', { maxDownloadMb: 40 })
  assert.equal(only.status, 422)
  assert.equal(only.json.error.code, 'plugin_option_instance_only')
  const same = await putOptions('ai-assets', { maxDownloadMb: 10, maxImagesPerDay: 3 })
  assert.equal(same.status, 200, same.text)
  assert.deepEqual(same.json.plugin.overrides, ['maxImagesPerDay'])
  assert.equal(same.json.plugin.options.maxImagesPerDay, 3, 'the project sets its own daily limit')
  // Mask keeps, null clears; the other page's values stay (a page changes only its own keys).
  assert.equal((await call('PUT', '/v1/instance/plugins/ai-assets/settings/provider', { body: { values: { openaiApiKey: '••••••' } } })).json.secrets.openaiApiKey.set, true)
  const cleared = await call('PUT', '/v1/instance/plugins/ai-assets/settings/provider', { body: { values: { openaiApiKey: null } } })
  assert.equal(cleared.json.secrets.openaiApiKey.set, false)
  assert.equal(cleared.json.values.provider, 'openai')
  assert.equal((await call('GET', '/v1/instance/plugins/ai-assets/settings/cost')).json.values.maxDownloadMb, 10)
  const bad = await call('PUT', '/v1/instance/plugins/ai-assets/settings/provider', { body: { values: { nope: 1 } } })
  assert.equal(bad.json.error.code, 'invalid_options')
  // TES-637: the whole-options route is gone; the pages are the one write path.
  assert.equal((await call('PUT', '/v1/instance/plugins/ai-assets/options', { body: { options: { provider: 'mock' } } })).status, 404)
})

test('Test: the plugin check runs in a project where it is on, as the caller', async () => {
  await call('PUT', '/v1/instance/plugins/ai-assets/settings/provider', { body: { values: { provider: 'mock' } } })
  const t = await call('POST', '/v1/instance/plugins/ai-assets/test')
  assert.equal(t.status, 200, t.text)
  assert.equal(t.json.ok, true, t.text)
  assert.equal(t.json.project.id, pid)
  assert.equal(t.json.title, 'Check the provider')
  await call('PUT', '/v1/instance/plugins/ai-assets/settings/provider', { body: { values: { provider: 'openai' } } })
  const failing = await call('POST', '/v1/instance/plugins/ai-assets/test')
  assert.equal(failing.json.ok, false)
  assert.ok(failing.json.summary.length > 0)
  assert.equal((await call('POST', '/v1/instance/plugins/seo/test')).json.error.code, 'plugin_not_installed')
})

test('persistence: a second process on the same database loads the installed plugin at start', async () => {
  const other = new App(loadConfig({ dataDir: h.dir, publicUrl: 'http://localhost:4498' }))
  await other.plugins.loadInstalled()
  assert.equal(other.plugins.plugins.get('ai-assets')?.origin, 'admin')
})

test('runtime unload: hooks and routes stop at once; setup() without cleanup reports that a restart finishes the job', async () => {
  const h3 = await securityHarness({ publicUrl: 'http://localhost:4497' })
  try {
    let commits = 0
    let timers = 0
    await h3.app.plugins.register([{
      name: 'probe', version: '1.0.0',
      setup: () => { timers++ }, // no cleanup returned
      hooks: { onPublish: () => { commits++ } },
      routes: (r: any) => r.get('/:pid/ping', (c: any) => c.json({ pong: true })),
      mcpTools: () => [{ name: 'probe_ping', description: 'Ping', run: () => ({ pong: true }) }],
    }] as never)
    await h3.call('POST', `/v1/projects/${h3.pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })
    const act = (title: string) => h3.call('POST', `/p/${h3.pid}/v1/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.create', publishedId: `p-${title}`, attributes: { _type: 'post', title } }, { actionType: 'sanity.action.document.publish', publishedId: `p-${title}` }] } })
    assert.equal((await act('one')).status, 200)
    await h3.app.plugins.idle()
    assert.equal(commits, 1)
    assert.equal((await h3.call('GET', `/plugins/probe/${h3.pid}/ping`)).json.pong, true)
    const r = await h3.app.plugins.unload('probe')
    assert.equal(r.clean, false)
    assert.match(r.reasons[0], /no cleanup function/)
    assert.equal(timers, 1)
    await act('two')
    await h3.app.plugins.idle()
    assert.equal(commits, 1, 'its hooks no longer run')
    assert.equal((await h3.call('GET', `/plugins/probe/${h3.pid}/ping`)).status, 404)
    const cat = (await h3.call('GET', '/v1/plugins/catalog')).json
    assert.deepEqual(cat.restartNeeded.map((x: any) => x.name), ['probe'])
  } finally { h3.cleanup() }
})

/** Server admin › AI settings: one custom connection to the mock with its key. */
const mockLlm = (apiKey: string) => ({ providers: [{ id: 'mock', kind: 'openai-compatible', baseUrl: LLM_URL }], models: [{ provider: 'mock', model: 'mock-llm-1' }], secrets: { mock: { apiKey } } })

test('Server admin › AI: default none; test connection against a mock; save applies without a restart; key sealed and never returned', async () => {
  const g = await call('GET', '/v1/instance/ai')
  assert.equal(g.status, 200, g.text)
  assert.equal(g.json.source, 'default')
  assert.equal(g.json.effective.available, false)
  assert.equal(agents(app).provider, null)
  // Dry run + verify with a wrong key: 422 with a hint, nothing stored.
  const wrong = await call('PATCH', '/v1/instance/ai', { body: { ...mockLlm('sk-wrong-key-0123456789'), dryRun: true, verify: true } })
  assert.equal(wrong.status, 422, wrong.text)
  assert.equal(wrong.json.error.code, 'llm_test_failed')
  assert.match(wrong.json.error.hint, /API key/)
  assert.equal((await call('GET', '/v1/instance/ai')).json.source, 'default')
  const KEY = 'sk-good-key-0123456789'
  const dry = await call('PATCH', '/v1/instance/ai', { body: { ...mockLlm(KEY), dryRun: true, verify: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.verify.ok, true)
  assert.equal(dry.json.verify.model, 'mock-llm-1')
  assert.equal(dry.json.source, 'default', 'a dry run stores nothing')
  assert.deepEqual(seen.at(-1)!.body.response_format.type, 'json_schema', 'one tiny structured call')
  const saved = await call('PATCH', '/v1/instance/ai', { body: { ...mockLlm(KEY), verify: true } })
  assert.equal(saved.status, 200, saved.text)
  assert.equal(saved.json.source, 'stored')
  assert.deepEqual(saved.json.secrets.providers.mock.apiKey.set, true)
  assert.equal(saved.json.effective.model, 'mock-llm-1')
  assert.equal(agents(app).provider?.model, 'mock-llm-1', 'in effect without a restart')
  const t = await call('POST', '/v1/instance/ai/test')
  assert.equal(t.json.ok, true, t.text)
  for (const r of [saved, await call('GET', '/v1/instance/ai'), await call('GET', '/v1/instance/plugins/ai-assets')]) assert.ok(!r.text.includes(KEY))
  assert.ok(!JSON.stringify(app.admin.db.prepare("SELECT value FROM meta WHERE key = 'instance.llm'").get()).includes(KEY), 'sealed at rest')
  assert.ok(!JSON.stringify(app.admin.db.prepare('SELECT * FROM audit_log').all()).includes(KEY))
  // Plugin details report the LLM it needs.
  assert.equal((await call('GET', '/v1/instance/plugins/ai-assets')).json.llm.available, true)
  // Another base URL without the key again drops it (a key goes only to the endpoint it was saved for).
  const moved = await call('PATCH', '/v1/instance/ai', { body: { providers: [{ id: 'mock', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:9/v1' }] } })
  assert.equal(moved.status, 200, moved.text)
  assert.equal(moved.json.secrets.providers.mock.apiKey.set, false)
  // A second process on the same database picks up a change.
  const other = new App(loadConfig({ dataDir: h.dir, publicUrl: 'http://localhost:4498' }))
  await call('PATCH', '/v1/instance/ai', { body: mockLlm(KEY) })
  assert.equal(agents(other).provider?.model, 'mock-llm-1')
  // Validation.
  const conn = (c: Record<string, unknown>) => ({ providers: [{ id: 'mock', kind: 'openai-compatible', baseUrl: LLM_URL, ...c }] })
  for (const [body, field] of [[conn({ kind: 'gpt' }), 'providers[0].kind'], [conn({ baseUrl: 'ftp://x' }), 'providers[0].baseUrl'], [conn({ baseUrl: 'http://169.254.169.254/v1' }), 'providers[0].baseUrl'],
    [conn({ kind: 'anthropic', effort: 'huge' }), 'providers[0].effort'], [{ nope: 1 }, 'nope']] as const) {
    const r = await call('PATCH', '/v1/instance/ai', { body })
    assert.equal(r.status, 422, `${JSON.stringify(body)}: ${r.text}`)
    assert.equal(r.json.error.details.field, field)
  }
  const anth = await call('PATCH', '/v1/instance/ai', { body: { providers: [{ id: 'claude', kind: 'anthropic' }], models: [{ provider: 'claude' }] } })
  assert.equal(anth.json.error.code, 'invalid_llm_settings', 'Anthropic needs a key')
  const reset = await call('DELETE', '/v1/instance/ai')
  assert.equal(reset.json.source, 'default')
  assert.equal(agents(app).provider, null)
  await new Promise((r) => setImmediate(r)) // the other connection looks for other processes' commits once per event-loop turn
  assert.equal(agents(other).provider, null)
  assert.equal((await call('POST', '/v1/instance/ai/test')).json.error.code, 'llm_not_configured')
})

test('Server admin › AI: a key in the environment configures nothing (TES-517)', async () => {
  process.env.ANTHROPIC_API_KEY = 'sk-ant-env-secret-0123456789'
  try {
    const g = await call('GET', '/v1/instance/ai')
    assert.notEqual(g.json.source, 'env')
    assert.equal(g.json.lockedByEnv, undefined)
    assert.ok(!g.text.includes('sk-ant-env-secret'))
    assert.equal(agents(app).provider, null)
  } finally { delete process.env.ANTHROPIC_API_KEY }
})

test('permissions: only instance admins; project admins, organization administrators, organization tokens and project tokens are refused', async () => {
  const pw = await hashPassword('member-password-1')
  app.admin.createUser({ email: 'orgadmin@plugins.test', name: 'Org admin', passwordHash: pw, status: 'active' })
  const A = app.admin.project(pid)!.organizationId
  await call('POST', `/v1/organizations/${A}/members`, { body: { currentPassword: 'owner-password-1', email: 'orgadmin@plugins.test', role: 'administrator' } })
  const orgAdmin = await h.login('orgadmin@plugins.test', 'member-password-1')
  const projectAdmin = await h.member('padmin@plugins.test', 'admin')
  const orgToken = (await call('POST', `/v1/organizations/${A}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'robot', role: 'administrator' } })).json.secret as string
  const projectToken = await h.token(['admin'])
  const who = [
    { label: 'project admin', opts: { cookie: projectAdmin.cookie, csrf: projectAdmin.csrf } },
    { label: 'organization administrator', opts: { cookie: orgAdmin.cookie, csrf: orgAdmin.csrf } },
    { label: 'organization token', opts: { token: orgToken } },
    { label: 'project token', opts: { token: projectToken } },
  ]
  const routes = [
    ['GET', '/v1/instance/plugins/ai-assets'], ['POST', '/v1/instance/plugins/seo-insights/install'], ['POST', '/v1/instance/plugins/ai-assets/uninstall'],
    ['GET', '/v1/instance/plugins/ai-assets/settings/provider'], ['PUT', '/v1/instance/plugins/ai-assets/settings/provider', { values: {} }], ['POST', '/v1/instance/plugins/ai-assets/test'],
    ['GET', '/v1/instance/ai'], ['PATCH', '/v1/instance/ai', { providers: [] }], ['DELETE', '/v1/instance/ai'], ['POST', '/v1/instance/ai/test'],
  ] as const
  for (const w of who) {
    for (const [m, path, body] of routes) {
      const r = await call(m, path, { ...w.opts, body })
      assert.ok(r.status === 401 || r.status === 403, `${w.label} ${m} ${path}: ${r.status} ${r.text}`)
    }
  }
  assert.equal(app.plugins.plugins.has('seo-insights'), false, 'nothing was installed')
})

test('MCP: get_plugin, update_plugin_settings, install, test and uninstall through call_api (a person approves; secrets and the AI providers in the Studio), and the AI tools for an instance admin\'s agent token', async () => {
  const pat = (await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'ops agent' } })).json.secret as string
  const A = app.admin.project(pid)!.organizationId
  const orgToken = (await call('POST', `/v1/organizations/${A}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'robot 2', role: 'administrator' } })).json.secret as string
  const names = await toolNames(pat)
  for (const n of ['get_plugin', 'update_plugin_settings', 'get_settings', 'update_settings', 'test_ai', 'call_api']) assert.ok(names.includes(n), n)
  assert.ok(!names.includes('set_plugin_options'), 'set_plugin_options is removed')
  const orgNames = await toolNames(orgToken)
  assert.ok(!orgNames.includes('get_plugin'), 'organization tokens never get them')
  // TES-712: the plugin routes of the instance through call_api (an organization token is refused before the route).
  const plugin = (token: string, name: string, action: string, more: Record<string, unknown> = {}) => tool(token, 'call_api', { method: 'POST', path: `/v1/instance/plugins/${name}/${action}`, body: {}, ...more })
  assert.equal((await plugin(orgToken, 'seo-insights', 'install', { dryRun: true })).data.code, 'path_not_allowed')
  const orgInstance = await tool(orgToken, 'update_plugin_settings', { scope: 'instance', plugin: 'ai-assets', section: 'provider', values: { provider: 'mock' }, confirm: true })
  assert.equal(orgInstance.ok, false, 'an organization token cannot change instance pages')

  const noConfirm = await plugin(pat, 'seo-insights', 'install')
  assert.equal(noConfirm.data.code, 'confirmation_required')
  // A dry run runs at once (installing is approval tier, its dry run is not held).
  const dry = await plugin(pat, 'seo-insights', 'install', { dryRun: true })
  assert.ok(dry.ok, JSON.stringify(dry.data))
  assert.equal(dry.data.preview.llm, 'optional')
  assert.equal(app.plugins.plugins.has('seo-insights'), false, 'a dry run installs nothing')
  // TES-856: installing is approval tier: the call waits in the server's Approvals; once the owner approves, it runs.
  const instHeld = await plugin(pat, 'seo-insights', 'install', { confirm: true })
  assert.equal(instHeld.data.status, 'approval_required', JSON.stringify(instHeld.data))
  assert.equal(app.plugins.plugins.has('seo-insights'), false, 'not installed yet')
  const inst = await approve(instHeld.data.approval)
  assert.equal(inst.plugin.origin, 'admin')
  const details = await tool(pat, 'get_plugin', { name: 'seo-insights' })
  assert.equal(details.data.plugin.title, 'SEO insights')
  const SECRET = 'sk-mcp-secret-0123456789abcdef'
  const noConfirmPage = await tool(pat, 'update_plugin_settings', { scope: 'instance', plugin: 'ai-assets', section: 'provider', values: { provider: 'openai' } })
  assert.equal(noConfirmPage.data.code, 'confirmation_required')
  // An API key is a secret option: Studio only. The agent is refused with the Studio address; the instance admin sets it there.
  const refused = await tool(pat, 'update_plugin_settings', { scope: 'instance', plugin: 'ai-assets', section: 'provider', values: { provider: 'openai', openaiApiKey: SECRET }, confirm: true })
  assert.equal(refused.data.code, 'studio_only', JSON.stringify(refused.data))
  assert.match(refused.data.details.url, /\/admin\/instance\/plugins$/)
  const opts = await call('PUT', '/v1/instance/plugins/ai-assets/settings/provider', { body: { values: { provider: 'openai', openaiApiKey: SECRET } } })
  assert.equal(opts.status, 200, opts.text)
  assert.equal(opts.json.secrets.openaiApiKey.set, true)
  assert.ok(!opts.text.includes(SECRET))
  assert.ok(!JSON.stringify(app.admin.db.prepare('SELECT * FROM audit_log').all()).includes(SECRET), 'secrets stay out of the audit log')
  const page = await tool(pat, 'get_plugin_settings', { scope: 'instance', plugin: 'ai-assets', section: 'provider' })
  assert.ok(page.ok && !JSON.stringify(page.data).includes(SECRET), 'read back masked')
  assert.equal(page.data.secrets.openaiApiKey.set, true)
  assert.equal((await call('PUT', '/v1/instance/plugins/ai-assets/settings/provider', { body: { values: { provider: 'mock', openaiApiKey: null } } })).status, 200)
  const tested = await plugin(pat, 'ai-assets', 'test')
  assert.ok(tested.ok, JSON.stringify(tested.data))
  assert.equal(tested.data.ok, true)
  const unHeld = await plugin(pat, 'seo-insights', 'uninstall', { confirm: true })
  assert.equal(unHeld.data.status, 'approval_required', JSON.stringify(unHeld.data))
  const un = await approve(unHeld.data.approval)
  assert.equal(un.clean, true)

  // The server's AI providers and keys are Studio only, dry runs too: the agent is refused with the Studio address.
  const ai = await tool(pat, 'update_settings', { scope: 'instance', section: 'ai', value: { ...mockLlm('sk-good-key-0123456789'), verify: true }, dryRun: true })
  assert.equal(ai.data.code, 'studio_only', JSON.stringify(ai.data))
  assert.match(ai.data.details.url, /\/admin\/instance\/ai\/providers$/)
  // The instance admin verifies and saves them in the Studio; the agent reads the section and tests AI.
  const verified = await call('PATCH', '/v1/instance/ai', { body: { ...mockLlm('sk-good-key-0123456789'), verify: true, dryRun: true } })
  assert.equal(verified.status, 200, verified.text)
  assert.equal(verified.json.verify.ok, true)
  const saved = await call('PATCH', '/v1/instance/ai', { body: mockLlm('sk-good-key-0123456789') })
  assert.equal(saved.status, 200, saved.text)
  assert.equal((await tool(pat, 'get_settings', { scope: 'instance', section: 'ai' })).data.source, 'stored')
  assert.equal((await tool(pat, 'test_ai', {})).data.ok, true)
  assert.ok(!JSON.stringify(app.admin.db.prepare('SELECT * FROM audit_log').all()).includes('sk-good-key-0123456789'))
  // TES-627: the trace export is the traceExport key of the instance ai section: Studio only for agents as well.
  const traceDry = await tool(pat, 'update_settings', { scope: 'instance', section: 'ai', value: { traceExport: { enabled: true, endpoint: 'https://otel.example.com/v1/traces', headers: { Authorization: 'Bearer trace-secret-77' } } }, dryRun: true })
  assert.equal(traceDry.data.code, 'studio_only', JSON.stringify(traceDry.data))
  assert.equal((await tool(pat, 'update_settings', { scope: 'instance', section: 'ai', value: { traceExport: { serviceName: 'cms' } }, confirm: true })).data.code, 'studio_only')
  assert.equal((await tool(pat, 'get_settings', { scope: 'instance', section: 'ai' })).data.traceExport.settings.enabled, false, 'nothing saved')
  const trace = await call('PUT', '/v1/instance/ai/telemetry', { body: { serviceName: 'cms', headers: { Authorization: 'Bearer trace-secret-77' } } })
  assert.equal(trace.status, 200, trace.text)
  const traced = (await tool(pat, 'get_settings', { scope: 'instance', section: 'ai' })).data
  assert.equal(traced.traceExport.settings.serviceName, 'cms')
  assert.equal(traced.source, 'stored', 'the LLM settings stay')
  assert.ok(!JSON.stringify(traced).includes('trace-secret-77') && !JSON.stringify(app.admin.db.prepare('SELECT * FROM audit_log').all()).includes('trace-secret-77'), 'header values are write-only')
  const orgTrace = await tool(orgToken, 'update_settings', { scope: 'instance', section: 'ai', value: { traceExport: { enabled: false } }, confirm: true })
  assert.equal(orgTrace.ok, false, 'an organization token cannot change the trace export')
  assert.equal((await tool(orgToken, 'get_settings', { scope: 'instance', section: 'ai' })).ok, false, 'nor read it')
  await call('DELETE', '/v1/instance/ai')
})
