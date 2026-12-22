// WS-A (TES-072): the plugins of the demo config plugins/separe.config.mjs (seo-insights and, TES-555, blocks-kit) and the three
// example plugins of examples/plugins/ (reading-time, color-palette, automation-step-example; TES-517: examples, not in
// the catalog or the demo). 0.44: SEO insights has its own test (plugin-seo-insights.test.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on
process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1' // the chat endpoint of this test is on 127.0.0.1 (plugin fetches go through the outbound guard)

const ROOT = resolve(import.meta.dirname, '..')
const dir = mkdtempSync(join(tmpdir(), 'separe-example-plugins-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-1'
// A config like the one a developer writes to try the examples: the demo config plus the three example plugins.
const configFile = join(dir, 'separe.config.mjs')
const ex = (name: string) => JSON.stringify(join(ROOT, 'examples', 'plugins', name, 'index.js'))
writeFileSync(configFile, `import demo from ${JSON.stringify(join(ROOT, 'plugins', 'separe.config.mjs'))}
export default { ...demo, plugins: [...demo.plugins, { use: ${ex('reading-time')}, enabled: false }, ${ex('color-palette')}, ${ex('automation-step-example')}] }
`)
await app.plugins.loadFromConfig(configFile)
const http = createHttpApp(app)

// A local endpoint standing in for a deploy hook.
const hits: { url: string; body: any }[] = []
const hookServer = createServer((req: IncomingMessage, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => { hits.push({ url: req.url ?? '', body: body ? JSON.parse(body) : null }); res.writeHead(req.url === '/fail' ? 500 : 200).end('ok') })
})
await new Promise<void>((r) => hookServer.listen(0, '127.0.0.1', r))
const hookUrl = `http://127.0.0.1:${(hookServer.address() as AddressInfo).port}`

let cookie = ''
let csrf = ''
let pid = ''
/** 0.121 (DUP-9): plugin options in-process; over HTTP the settings pages are the one write path (test/plugin-settings.test.ts). */
const putOptions = (name: string, options: Record<string, unknown>): { status: number; json: any; text: string } => {
  let r: { status: number; json: any }
  try { r = { status: 200, json: { plugin: app.plugins.configure(pid, name, { options }) } } } catch (e: any) { r = { status: e.status ?? 500, json: e.toJSON?.() ?? { error: { message: String(e) } } } }
  return { ...r, text: JSON.stringify(r.json) }
}
async function call(method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { cookie, 'x-csrf-token': csrf }
  if (body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  try { return { status: res.status, json: JSON.parse(text) } } catch { return { status: res.status, json: text as any } }
}
const act = (actions: unknown[]) => call('POST', `/p/${pid}/v1/data/actions/production`, { actions })

test.after(async () => { await app.plugins.dispose(); hookServer.close(); rmSync(dir, { recursive: true, force: true }) })

test('the example plugins load with their Studio modules', async () => {
  assert.deepEqual(app.plugins.loadErrors, [])
  assert.deepEqual([...app.plugins.plugins.keys()], ['seo', 'seo-insights', 'blocks-kit', 'reading-time', 'color-palette', 'automation-step-example']) // seo: built in, listed for its instance options; TES-555: blocks-kit is in the demo config
  const s = await call('POST', '/v1/auth/setup', { setupToken: 'setup-1', email: 'o@test.dev', password: 'password1234', projectName: 'Site' })
  csrf = s.json.csrfToken
  pid = s.json.project.id
  // 0.44: reading-time is off in projects until turned on (its badge sits in every editor header).
  assert.equal((await call('GET', `/v1/projects/${pid}/plugins/reading-time`)).json.plugin.enabled, false)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { plugins: { 'reading-time': true } })).status, 200)
  // TES-555: Blocks kit too (off in new projects; the seed turns it on in the Demo site only).
  assert.equal((await call('GET', `/v1/projects/${pid}/plugins/blocks-kit`)).json.plugin.enabled, false)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { plugins: { 'blocks-kit': true } })).status, 200)
  // SEO insights too: it needs a Search Console connection, so a project admin turns it on (manifest defaultEnabled: false).
  assert.equal((await call('GET', `/v1/projects/${pid}/plugins/seo-insights`)).json.plugin.enabled, false)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { plugins: { 'seo-insights': true } })).status, 200)
  const list = (await call('GET', `/v1/projects/${pid}/plugins`)).json.plugins
  for (const p of list) {
    assert.equal(p.enabled, true)
    if (!p.studio) { assert.equal(p.name, 'automation-step-example'); continue } // steps only, no Studio module
    const mod = await http.request(`http://cms.test${p.studio.entry}`)
    assert.equal(mod.status, 200, p.studio.entry)
  }
  const schema = await call('POST', `/v1/projects/${pid}/schema/deploy`, { schema: { types: [{ name: 'post', type: 'document', fields: [
    { name: 'title', type: 'string' },
    { name: 'accent', type: 'color', options: { component: 'color-palette' }, validation: [{ plugin: 'color-palette.inPalette' }] },
    { name: 'badge', type: 'color', options: { component: 'color-palette', palette: [{ title: 'Gold', value: '#d4af37' }] }, validation: [{ plugin: 'color-palette.inPalette' }] },
    { name: 'body', type: 'array', of: [{ type: 'block' }], validation: [{ plugin: 'reading-time.length', options: { min: 5, max: 50 }, level: 'warning' }] },
    { name: 'readingMinutes', type: 'number', readOnly: true },
  ] }] } })
  assert.equal(schema.status, 200, JSON.stringify(schema.json))
})

test('Studio modules only import the shared modules or relative files, and only names the Studio exports', () => {
  const shim = readFileSync(join(ROOT, 'admin/public/plugin-shims/studio.js'), 'utf8')
  const exported = new Set(shim.slice(shim.indexOf('export const {') + 14, shim.indexOf('} = M')).split(',').map((s) => s.trim()).filter(Boolean))
  const sdk = readFileSync(join(ROOT, 'admin/src/components/plugins/sdk.ts'), 'utf8')
  const studioKeys = sdk.slice(sdk.indexOf('export const studio = {') + 23, sdk.indexOf('\n} satisfies ', sdk.indexOf('export const studio = {')))
    .replace(/\/\/.*$/gm, '').split(',').map((s) => s.split(':')[0].trim()).filter(Boolean)
  assert.deepEqual([...exported].sort(), [...new Set(studioKeys)].sort(), 'plugin-shims/studio.js and sdk.ts must export the same names')
  for (const name of ['reading-time', 'seo-insights', 'color-palette']) {
    const studioDir = join(ROOT, ['reading-time', 'color-palette'].includes(name) ? 'examples/plugins' : 'plugins', name, 'studio')
    for (const f of readdirSync(studioDir).filter((x) => x.endsWith('.js'))) {
      const src = readFileSync(join(studioDir, f), 'utf8')
      for (const m of src.matchAll(/import\s+(?:\{([^}]*)\}|[\w*\s,{}]+)\s+from\s+'([^']+)'/g)) {
        const spec = m[2]
        assert.ok(['react', 'react/jsx-runtime', 'react-dom', '@separecms/studio'].includes(spec) || spec.startsWith('./'), `${name}/${f} imports ${spec}`)
        if (spec === '@separecms/studio') for (const n of m[1].split(',').map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean)) assert.ok(exported.has(n), `${name}/${f}: @separecms/studio has no export "${n}"`)
      }
    }
  }
})

test('reading-time: the validator warns, the hook fills readingMinutes, the MCP tool counts', async () => {
  const body = [{ _type: 'block', _key: 'a', style: 'normal', markDefs: [], children: [{ _type: 'span', _key: 'a1', marks: [], text: 'Too short' }] }]
  const r = await act([{ actionType: 'sanity.action.document.create', publishedId: 'p1', attributes: { _type: 'post', title: 'Hello', body } }])
  const w = r.json.validation[0].warnings
  assert.ok(w.some((i: any) => i.path === 'body' && /2 words; aim for at least 5/.test(i.message)), JSON.stringify(w))
  assert.equal(r.json.validation[0].valid, true) // warnings never block
  const doc = (await call('GET', `/p/${pid}/v1/data/doc/production/drafts.p1`)).json.documents[0]
  assert.equal(doc.readingMinutes, 1)
  const { secret } = app.admin.createToken({ projectId: pid, label: 'agent', permissions: ['content:read'] })
  const res = await http.request('http://cms.test/mcp', { method: 'POST', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'reading_time_count', arguments: { id: 'p1' } } }) })
  const out = (await res.json() as any).result.structuredContent
  assert.deepEqual({ words: out.words, minutes: out.minutes }, { words: 3, minutes: 1 })
})

test('color-palette: values must come from the field or project palette', async () => {
  const off = await act([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { accent: '#123456', badge: '#2563eb' } } }])
  const errs = off.json.validation[0].errors
  assert.ok(errs.some((e: any) => e.path === 'accent' && /not in the palette \(Ink, Slate/.test(e.message)))
  assert.ok(errs.some((e: any) => e.path === 'badge' && /not in the palette \(Gold\)/.test(e.message)))
  const on = await act([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { accent: '#2563EB', badge: '#d4af37' } } }])
  assert.equal(on.json.validation[0].errors.length, 0)
  const custom = await putOptions('color-palette', { allowCustom: true })
  assert.equal(custom.status, 200)
  const free = await act([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { accent: '#123456' } } }])
  assert.equal(free.json.validation[0].errors.length, 0)
})

test('automation-step-example: slugify runs, chat-post posts through ctx.fetch with its x-secret URL, and dry runs skip it', async () => {
  const { automations } = await import('../src/automations/service.ts')
  const svc = automations(app)
  const types = (await call('GET', `/v1/projects/${pid}/automations/step-types`)).json.stepTypes.map((t: any) => t.type)
  assert.ok(types.includes('plugin:automation-step-example/slugify') && types.includes('plugin:automation-step-example/chat-post'))
  const prev = process.env.SEPARE_ALLOW_PRIVATE_NETWORK
  process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1'
  process.env.SEPARE_SECRET_KEY ??= 'example-plugins-secret-key-0123456789'
  try {
    assert.equal((await call('PUT', `/v1/projects/${pid}/automation-secrets/CHAT_URL`, { value: `${hookUrl}/chat` })).status, 201)
    const def = { id: 'slug-and-post', title: 'Slug and post', trigger: { type: 'manual' }, steps: [
      { id: 'slug', type: 'plugin:automation-step-example/slugify', with: { text: 'Héllo, Wörld & Friends!' } },
      { id: 'post', type: 'plugin:automation-step-example/chat-post', with: { url: { secret: 'CHAT_URL' }, text: { expr: '"New slug: " + $steps.slug.slug' } } },
    ] }
    const saved = await call('PUT', `/v1/projects/${pid}/automations/slug-and-post`, { definition: def })
    assert.equal(saved.status, 200, JSON.stringify(saved.json))
    const dry = (await call('POST', `/v1/projects/${pid}/automations/dry-run`, { id: 'slug-and-post' })).json
    assert.equal(dry.status, 'succeeded', JSON.stringify(dry))
    assert.equal(dry.steps[0].output.slug, 'hello-world-friends')
    assert.equal(dry.steps[1].dryRun, 'skipped')
    assert.equal(dry.steps[1].output.mocked, true)
    assert.equal((await call('PATCH', `/v1/projects/${pid}/automations/slug-and-post`, { enabled: true })).status, 200)
    const before = hits.length
    const run = (await call('POST', `/v1/projects/${pid}/automations/slug-and-post/run`, {})).json
    await svc.engine.idle()
    const done = (await call('GET', `/v1/projects/${pid}/automation-runs/${run.id}`)).json
    assert.equal(done.status, 'succeeded', JSON.stringify(done))
    const hit = hits.slice(before).find((h) => h.url === '/chat')
    assert.equal(hit?.body.text, 'New slug: hello-world-friends')
    assert.deepEqual(done.steps[1].output, { ok: true, status: 200 })
    assert.ok(!JSON.stringify(done).includes(hookUrl), 'the secret URL never appears in the run')
  } finally {
    if (prev === undefined) delete process.env.SEPARE_ALLOW_PRIVATE_NETWORK; else process.env.SEPARE_ALLOW_PRIVATE_NETWORK = prev
  }
})
