// TES-323: the plugin tutorial in docs/extending/plugins/write-a-plugin.md works as written. Every code block marked
// `<!-- tutorial-file: <path> -->` is copied verbatim into a temporary folder; the server loads the config from there,
// and the plugin is exercised the way the tutorial describes (hook, validator, route, MCP tool, settings, skill, catalog).
// The tutorial is the example plugin examples/plugins/reading-time (TES-517: an example, not a shipped plugin), and the
// blocks must equal its files. In the tutorial the reader's copy lives in plugins/reading-time/ of their own project.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { registerHooks } from 'node:module'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'

const ROOT = resolve(import.meta.dirname, '..')
const guide = readFileSync(join(ROOT, 'docs/extending/plugins/write-a-plugin.md'), 'utf8')

// The tutorial's files: a marker comment, then a fenced block.
const files = new Map<string, string>()
for (const m of guide.matchAll(/<!-- tutorial-file: (\S+) -->\n```[a-z]*\n([\s\S]*?)\n```/g)) files.set(m[1], `${m[2]}\n`)

const dir = mkdtempSync(join(tmpdir(), 'separe-tutorial-'))
for (const [rel, text] of files) { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), text) }

// Outside the repository `separe/schema` does not resolve until the package is published; the guide's
// "Importing separe/schema" section says how. Here: resolve it to this checkout's SDK (as `npm link separe` would).
const sdk = pathToFileURL(join(ROOT, 'sdk/schema.js')).href
const hooks = registerHooks({ resolve: (spec, ctx, next) => (spec === 'separe/schema' ? { url: sdk, shortCircuit: true } : next(spec, ctx)) })

const app = new App(loadConfig({ dataDir: join(dir, 'data'), publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-tutorial'
await app.plugins.loadFromConfig(join(dir, 'separe.config.mjs'))
const http = createHttpApp(app)
test.after(async () => { hooks.deregister(); await app.plugins.dispose(); rmSync(dir, { recursive: true, force: true }) })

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
const mcp = async (token: string, name: string, args: Record<string, unknown>) =>
  (await call('POST', '/mcp?toolsets=core,reading-time', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json.result

let pid = ''
/** 0.121 (DUP-9): plugin options in-process; over HTTP the settings pages are the one write path (test/plugin-settings.test.ts). */
const putOptions = (name: string, options: Record<string, unknown>): { status: number; json: any; text: string } => {
  let r: { status: number; json: any }
  try { r = { status: 200, json: { plugin: app.plugins.configure(pid, name, { options }) } } } catch (e: any) { r = { status: e.status ?? 500, json: e.toJSON?.() ?? { error: { message: String(e) } } } }
  return { ...r, text: JSON.stringify(r.json) }
}
let reader = ''

test('tutorial: the guide has every file, they match examples/plugins/reading-time, and the server loads the plugin without warnings', () => {
  assert.deepEqual([...files.keys()].sort(), ['plugins/reading-time/icon.svg', 'plugins/reading-time/index.js', 'plugins/reading-time/manifest.json', 'plugins/reading-time/package.json',
    'plugins/reading-time/skills/reading-time/SKILL.md', 'plugins/reading-time/studio/count.js', 'plugins/reading-time/studio/index.js', 'plugins/reading-time/test/reading-time.test.js', 'separe.config.mjs'])
  // package.json is the publishing step; the example in the repository has none.
  for (const [rel, text] of files) if (rel.startsWith('plugins/') && !rel.endsWith('package.json')) assert.equal(text, readFileSync(join(ROOT, 'examples', rel), 'utf8'), `${rel} in the guide differs from examples/${rel}`)
  assert.deepEqual(app.plugins.loadErrors, [])
  const lp = app.plugins.plugins.get('reading-time')!
  assert.ok(lp, 'loaded')
  assert.equal(lp.manifest?.title, 'Reading time')
  assert.deepEqual(lp.warnings, [])
  assert.match(lp.icon.iconUrl ?? '', /^data:image\/svg\+xml;base64,/) // 0.31: the tutorial's icon.svg passes the checks
  assert.equal(JSON.parse(files.get('plugins/reading-time/package.json')!).version, lp.version)
})

const block = (key: string, text: string) => ({ _type: 'block', _key: key, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: `${key}s`, marks: [], text }] })

test('tutorial: step 6 schema, the hook fills readingMinutes and the validator warns about length', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-tutorial', email: 'o@test.dev', password: 'password1234', projectName: 'Blog' } })
  assert.ok(s.status === 200 || s.status === 201, JSON.stringify(s.json))
  csrf = s.json.csrfToken
  pid = s.json.project.id
  const { loadConfigFile } = await import('../src/plugins/config.ts')
  const { config } = await loadConfigFile(join(dir, 'separe.config.mjs'))
  const deploy = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: config.schema } })
  assert.equal(deploy.status, 200, JSON.stringify(deploy.json))
  const long = Array.from({ length: 8 }, (_, i) => block(`b${i}`, 'word '.repeat(200)))
  const w = await call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: [
    { actionType: 'sanity.action.document.create', publishedId: 'short', attributes: { _type: 'post', title: 'Short post', body: [block('a', 'Just a few words.')] } },
    { actionType: 'sanity.action.document.publish', publishedId: 'short' },
    { actionType: 'sanity.action.document.create', publishedId: 'long', attributes: { _type: 'post', title: 'Long post', body: long } },
    { actionType: 'sanity.action.document.publish', publishedId: 'long' },
  ] } })
  assert.equal(w.status, 200, JSON.stringify(w.json))
  const docs = (await call('GET', `/p/${pid}/v1/data/doc/production/short,long`)).json.documents
  assert.deepEqual(docs.map((d: any) => d.readingMinutes), [1, 8])
  const v = JSON.stringify((await call('POST', `/p/${pid}/v1/data/validate/production`, { body: { ids: ['long', 'short'] } })).json)
  assert.match(v, /1600 words; aim for at most 1500/)
  assert.match(v, /4 words; aim for at least 50/)
  reader = app.admin.createToken({ projectId: pid, label: 'reader', permissions: ['content:read'] }).secret
})

test('tutorial: the route answers the counts, a PluginError for a missing document, 401 without a caller', async () => {
  const r = await call('GET', `/plugins/reading-time/${pid}/documents/short`, { token: reader })
  assert.deepEqual(r.json, { id: 'short', type: 'post', words: 6, minutes: 1, fields: { title: 2, body: 4 }, wordsPerMinute: 200 })
  assert.equal((await call('GET', `/plugins/reading-time/${pid}/documents/short`, { noAuth: true })).status, 401)
  const nope = await call('GET', `/plugins/reading-time/${pid}/documents/nope`, { token: reader })
  assert.equal(nope.status, 404)
  assert.deepEqual(nope.json.error, { code: 'reading_time_not_found', message: 'No document nope', hint: 'Check the id. The draft is read when there is one' })
})

test('tutorial: the settings change the count; the MCP tool, the skill and the catalog', async () => {
  const set = await putOptions('reading-time', { wordsPerMinute: 400, fields: ['body'] })
  assert.equal(set.status, 200, JSON.stringify(set.json))
  const count = await mcp(reader, 'reading_time_count', { id: 'long' })
  assert.deepEqual(count.structuredContent, { id: 'long', type: 'post', words: 1600, minutes: 4, fields: { body: 1600 }, wordsPerMinute: 400 })
  const tools = (await call('POST', '/mcp?toolsets=core,reading-time', { token: reader, body: { jsonrpc: '2.0', id: 2, method: 'tools/list' } })).json.result.tools
  assert.equal(tools.find((t: any) => t.name === 'reading_time_count').annotations.readOnlyHint, true)
  const skill = await call('GET', '/v1/skills/reading-time', { noAuth: true })
  assert.equal(skill.status, 200)
  assert.match(skill.json, /^---\nname: reading-time/)
  const catalog = (await call('GET', '/v1/plugins/catalog')).json.plugins.find((p: any) => p.name === 'reading-time')
  assert.deepEqual({ icon: catalog.icon, category: catalog.category, outbound: catalog.network.outbound, skills: catalog.skills }, { icon: './icon.svg', category: 'editing', outbound: false, skills: ['reading-time'] })
  assert.match(catalog.iconUrl, /^data:image\/svg\+xml;base64,/)
})

test('tutorial: step 7 unit tests pass as written (node --test, with separe/schema linked)', () => {
  // `npm link separe` in a child process: a loader that resolves separe/schema to this checkout's SDK.
  const loader = join(dir, 'link-separe.mjs')
  writeFileSync(loader, `import { registerHooks } from 'node:module'\nregisterHooks({ resolve: (spec, ctx, next) => (spec === 'separe/schema' ? { url: ${JSON.stringify(sdk)}, shortCircuit: true } : next(spec, ctx)) })\n`)
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(loader).href, '--test', join(dir, 'plugins/reading-time/test/reading-time.test.js')], { encoding: 'utf8', cwd: dir, env: Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_TEST_CONTEXT')) })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(r.stdout, /pass 4/)
  assert.match(r.stdout, /fail 0/)
})
