// TES-535: project settings as code. GET/PUT /v1/projects/:pid/settings-file, MCP call_api (the export) and
// import_project_settings, and `separe pull settings` with the settings part of `separe deploy`. The file never holds a secret (settings,
// plugin secrets, webhook secrets, headers and URLs); push checks the whole file first (unknown keys, secrets, unknown
// plugins and datasets), merges, keeps the target's secrets, and is refused to non-admins.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { securityHarness } from './security-helpers.ts'
import { builtinAgent } from '../src/ai/agents.ts'
import { definePlugin } from '../sdk/schema.js'
import { deployCli, pullCli } from '../sdk/cli/deploy.ts'
import { agents } from '../src/agent/index.ts'
import '../src/cli/local-server.ts' // commands without --url run the server in-process (sdk/cli/local-backend.ts)

const quiet = async <T>(fn: () => Promise<T> | T) => { const e = console.error; console.error = () => {}; try { return await fn() } finally { console.error = e } }
const crm = definePlugin({
  name: 'crm', version: '1.0.0',
  options: [{ name: 'apiKey', type: 'string', options: { secret: true } }, { name: 'listName', type: 'string' }, { name: 'batch', type: 'number' }, { name: 'logo', type: 'image' }],
} as any)
const h = await quiet(() => securityHarness({}, { plugins: [crm] }))
const tmp = mkdtempSync(join(tmpdir(), 'separe-settings-file-'))
test.after(() => { h.cleanup(); rmSync(tmp, { recursive: true, force: true }) })
const A = `/v1/projects/${h.pid}`
const SECRETS = ['PREVIEW-SECRET-0123456789', 'MAPKEY-SECRET-42', 'CRM-API-KEY-SECRET', 'HEADER-SECRET-VALUE', 'KEY-IN-PATH-777', 'QS-SECRET-888', 'whsec-chosen-secret-0123456789']

// The project A: settings with secrets, a plugin with a secret, a role, two webhooks (one with a key in its URL).
assert.equal((await h.call('POST', `${A}/datasets`, { body: { name: 'staging', visibility: 'private' } })).status, 201)
const patched = await h.call('PATCH', A, { body: { settings: {
  preview: { url: 'https://site.test/api/draft?path={path}', secret: SECRETS[0] },
  map: { apiKey: SECRETS[1], attribution: 'Maps by someone' },
  cache: { maxAge: 60, purge: { provider: 'cloudflare', zoneId: 'zone-1', apiToken: 'env:CF_PURGE_TOKEN' } },
  timeZone: 'Europe/Bratislava',
} } })
assert.equal(patched.status, 200, patched.text)
assert.equal((await h.call('PATCH', `${A}/plugins`, { body: { plugins: { crm: true } } })).status, 200)
assert.equal((await h.call('PUT', `${A}/plugins/crm/settings/general`, { body: { values: { apiKey: SECRETS[2], listName: 'Leads', batch: 10 } } })).status, 200)
assert.equal((await h.call('POST', `${A}/roles`, { body: { name: 'Translator', permissions: ['content:read', 'content:write'], datasets: ['staging'] } })).status, 201)
const hook = await h.call('POST', `${A}/hooks`, { body: { name: 'Deploy', dataset: 'production', url: `https://hooks.example.com/deploy/${SECRETS[4]}?token=${SECRETS[5]}`, headers: { 'X-Key': SECRETS[3] }, secret: SECRETS[6] } })
assert.equal(hook.status, 201, hook.text)
assert.equal((await h.call('POST', `${A}/hooks`, { body: { name: 'Revalidate', dataset: 'staging', url: 'https://site.test/api/revalidate', events: ['published'] } })).status, 201)
const admin = await h.token(['admin'])
const editor = await h.token(['content:read', 'content:write', 'content:publish'])

const pull = async (pid = h.pid, token?: string) => h.call('GET', `/v1/projects/${pid}/settings-file`, token ? { token } : {})
const push = async (file: unknown, q = '', pid = h.pid, token?: string) => h.call('PUT', `/v1/projects/${pid}/settings-file${q}`, { body: file, ...(token ? { token } : {}) })

test('pull: settings, plugin options, roles and webhooks; never a secret, a header or a webhook URL', async () => {
  const r = await pull()
  assert.equal(r.status, 200, r.text)
  const f = r.json
  assert.equal(f.format, 'separe-project-settings')
  assert.equal(f.version, 1)
  assert.equal(f.settings.timeZone, 'Europe/Bratislava')
  assert.equal(f.settings.preview.url, 'https://site.test/api/draft?path={path}')
  assert.equal(f.settings.cache.maxAge, 60)
  assert.equal(f.settings.cache.purge.zoneId, 'zone-1')
  assert.equal(f.settings.map.attribution, 'Maps by someone')
  assert.ok(f.settings.i18n)
  assert.deepEqual(f.plugins.crm, { enabled: true, options: { listName: 'Leads', batch: 10 } })
  assert.equal(f.roles[0].name, 'Translator')
  assert.deepEqual(f.webhooks.map((w: any) => [w.name, w.dataset, w.url, w.host]), [['Deploy', 'production', null, 'hooks.example.com'], ['Revalidate', 'staging', null, 'site.test']])
  const text = JSON.stringify(f)
  for (const s of SECRETS) assert.ok(!text.includes(s), `no ${s}`)
  assert.equal(f.settings.cache.purge.apiToken, 'env:CF_PURGE_TOKEN', 'an environment reference is not a secret: it travels')
  for (const k of ['"secret"', '"apiKey"', '"headers"', 'retentionDays', 'defaultDataset', 'schemaOwner', '"firewall"']) assert.ok(!text.includes(k), `no ${k}`)
  assert.equal(r.headers.get('cache-control'), 'private, no-store')
  assert.equal(JSON.stringify((await pull()).json), JSON.stringify(f), 'pulling twice gives the same file (no time stamp, sorted keys)')
})

test('permissions: pull and push are for admins; MCP offers the import to admins only and the export through call_api; import needs confirm', async () => {
  assert.equal((await pull(h.pid, editor)).status, 403)
  const file = (await pull()).json
  assert.equal((await push(file, '?dryRun=true', h.pid, editor)).status, 403)
  assert.equal((await h.call('GET', `${A}/settings-file`, { anonymous: true })).status, 401)
  const rpc = (token: string, method: string, params?: unknown) => h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method, params } })
  const names = (t: string) => (async () => (await rpc(t, 'tools/list')).json.result.tools.map((x: any) => x.name))()
  assert.ok((await names(admin)).includes('import_project_settings'))
  assert.ok(!(await names(editor)).includes('import_project_settings'))
  assert.ok((await rpc(editor, 'tools/call', { name: 'call_api', arguments: { path: `${A}/settings-file` } })).json.result.isError, 'the export is for admins through call_api too')
  const exp = await rpc(admin, 'tools/call', { name: 'call_api', arguments: { path: `${A}/settings-file` } })
  const text = exp.json.result.content[0].text
  for (const s of SECRETS) assert.ok(!text.includes(s), `MCP: no ${s}`)
  const noConfirm = await rpc(admin, 'tools/call', { name: 'import_project_settings', arguments: { file, dryRun: false } })
  assert.ok(noConfirm.json.result?.isError || noConfirm.json.error, 'a real import needs confirm: true')
  const dry = await rpc(admin, 'tools/call', { name: 'import_project_settings', arguments: { file, dryRun: true } })
  assert.ok(!dry.json.result.isError, dry.text)
  assert.equal(JSON.parse(dry.json.result.content[0].text).dryRun, true, 'dry run by default')
})

test('diff of the project\'s own file is empty; a dry run changes nothing; push applies and keeps every secret', async () => {
  const file = (await pull()).json
  const same = await push(file, '?dryRun=true')
  assert.equal(same.status, 200, same.text)
  assert.deepEqual(same.json.changes, [])
  // Change a setting, clear one, a plugin option, a role, a webhook, and add a new webhook (with its URL).
  file.settings.cache.maxAge = 120
  file.settings.map.attribution = null
  file.plugins.crm.options.batch = 25
  file.roles[0].permissions = ['content:read']
  file.webhooks[1].events = ['published', 'unpublished']
  file.webhooks.push({ name: 'Search index', dataset: 'production', url: 'https://search.test/hook', events: ['published'] })
  const before = h.app.project(h.pid).settings
  const dry = await push(file, '?dryRun=true')
  assert.equal(dry.status, 200, dry.text)
  const paths = dry.json.changes.map((c: any) => `${c.action} ${c.path}`)
  assert.deepEqual(paths.sort(), [
    'clear settings.map.attribution', 'create webhooks["Search index" in production]', 'set plugins.crm.options.batch', 'set settings.cache.maxAge',
    'update roles["Translator"].permissions', 'update webhooks["Revalidate" in staging].events',
  ].sort())
  assert.deepEqual(h.app.project(h.pid).settings, before, 'the dry run wrote nothing')
  assert.equal(h.app.admin.hooks(h.pid).length, 2)
  const r = await push(file)
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.applied, ['settings', 'plugins.crm.options.general', 'roles["Translator"]', 'webhooks["Revalidate" in staging]', 'webhooks["Search index" in production]'])
  const s = h.app.project(h.pid).settings
  assert.equal(s.cache!.maxAge, 120)
  assert.equal(s.map!.attribution, undefined, 'a cleared setting is gone')
  // Secrets the file never held are kept.
  assert.equal(s.preview!.secret, SECRETS[0])
  assert.equal(s.map!.apiKey, SECRETS[1])
  assert.equal((s.cache!.purge as any).apiToken, 'env:CF_PURGE_TOKEN')
  assert.equal(h.app.plugins.options(h.app.project(h.pid), 'crm').apiKey, SECRETS[2])
  const deploy = h.app.admin.hooks(h.pid).find((x) => x.name === 'Deploy')!
  assert.equal(deploy.secret, SECRETS[6])
  assert.equal(deploy.headers['X-Key'], SECRETS[3])
  assert.ok(deploy.url.includes(SECRETS[4]), 'a webhook URL the file left out (null) is kept')
  assert.deepEqual(h.app.admin.hooks(h.pid).find((x) => x.name === 'Revalidate')!.events, ['published', 'unpublished'])
  assert.ok(h.app.admin.hooks(h.pid).some((x) => x.name === 'Search index'))
  // Pushing the same file again changes nothing; the push is in the activity log.
  assert.deepEqual((await push(file, '?dryRun=true')).json.changes, [])
  const act = await h.call('GET', `${A}/activity?action=project.settings_file_pushed`)
  assert.equal(act.status, 200, act.text)
  assert.equal(act.json.events.length, 1, 'one entry for the push (dry runs and no-op pushes record nothing)')
  assert.ok(!JSON.stringify(act.json).includes(SECRETS[0]))
})

test('TES-583: a role\'s write limit travels in the file, languages too; a key left out is no difference', async () => {
  const pull = async () => { const r = await h.call('GET', `/v1/projects/${h.pid}/settings-file`); assert.equal(r.status, 200, r.text); return r.json.file ?? r.json }
  const f = await pull(), role = f.roles.find((r: any) => r.name === 'Translator')
  assert.equal(role.writeScope ?? null, null)
  role.writeScope = { locales: ['de'] }
  const r = await push(f)
  assert.equal(r.status, 200, r.text)
  assert.deepEqual((await pull()).roles.find((x: any) => x.name === 'Translator').writeScope, { filter: null, fields: null, locales: ['de'] })
  assert.deepEqual((await push(f, '?dryRun=true')).json.changes, [], 'the same limit, written without its empty keys')
  role.writeScope = { languages: ['de'] }
  assert.equal((await push(f, '?dryRun=true')).status, 422)
  role.writeScope = null
  assert.equal((await push(f)).status, 200)
})

test('the whole file is checked first: unknown keys, secrets, unknown plugins and datasets; nothing is written', async () => {
  const file = (await pull()).json
  file.extra = 1
  file.settings.preview.secret = 'sneaky-secret-value-123456'
  file.settings.firewall = { mode: 'off' }
  file.settings.history = { days: 3 }
  file.settings.nope = true
  file.plugins.nothere = { enabled: true }
  file.plugins.crm.options.apiKey = 'leak'
  file.roles.push({ name: 'Bad', permissions: ['admin'] })
  file.roles[0].colour = 'red'
  file.webhooks.push({ name: 'X', dataset: 'missing', url: 'https://x.test' })
  file.webhooks.push({ name: 'New one', dataset: 'production' })
  const before = JSON.stringify(h.app.project(h.pid).settings)
  const r = await push(file, '?dryRun=true')
  assert.equal(r.status, 422, r.text)
  assert.equal(r.json.error.code, 'invalid_settings_file')
  const got = r.json.error.details.problems.map((p: any) => `${p.code} ${p.path}`)
  for (const want of ['unknown_key extra']) assert.ok(got.includes(want), `${want} in ${got}`)
  assert.equal(JSON.stringify(h.app.project(h.pid).settings), before)
  // The settings problems come first; then fix those and see the rest.
  delete file.extra
  const r2 = await push(file)
  const got2 = r2.json.error.details.problems.map((p: any) => `${p.code} ${p.path}`)
  for (const want of ['secret_in_file settings', 'unknown_key settings.firewall', 'unknown_key settings.history.days', 'unknown_key settings.nope', 'not_found plugins.nothere', 'secret_in_file plugins.crm.options',
    'bad_request roles[1]', 'unknown_key roles[0].colour']) assert.ok(got2.includes(want), `${want} in ${JSON.stringify(got2)}`)
  assert.ok(got2.some((x: string) => /^not_found webhooks\[\d\]\.dataset$/.test(x)) && got2.some((x: string) => /^invalid webhooks\[\d\]\.url$/.test(x)), JSON.stringify(got2))
  assert.equal(JSON.stringify(h.app.project(h.pid).settings), before, 'nothing written')
  assert.equal((await push({ format: 'other', version: 1 }, '?dryRun=true')).json.error.details.problems[0].path, 'format')
  assert.equal((await push([1, 2], '?dryRun=true')).status, 400)
})

test('an agency applies one project\'s file to another project; webhooks new there need their URL', async () => {
  const b = await h.call('POST', '/v1/projects', { body: { name: 'Client B' } })
  assert.equal(b.status, 201, b.text)
  const pidB = b.json.project.id
  assert.equal((await h.call('POST', `/v1/projects/${pidB}/datasets`, { body: { name: 'staging', visibility: 'private' } })).status, 201)
  const file = (await pull()).json
  const refused = await push(file, '', pidB)
  assert.equal(refused.status, 422)
  assert.match(JSON.stringify(refused.json.error.details.problems), /needs a url/)
  file.webhooks = file.webhooks.map((w: any) => ({ ...w, url: `https://client-b.test/${w.name.replace(/\s/g, '-')}` }))
  const r = await push(file, '', pidB)
  assert.equal(r.status, 200, r.text)
  const sb = h.app.project(pidB).settings
  assert.equal(sb.cache!.maxAge, 120)
  assert.equal(sb.timeZone, 'Europe/Bratislava')
  assert.equal(sb.preview!.secret, undefined, 'secrets never travel to another project')
  assert.ok(h.app.identity.store.roleByName(pidB, 'Translator'))
  assert.equal(h.app.admin.hooks(pidB).length, 3)
  assert.deepEqual((await push(file, '?dryRun=true', pidB)).json.changes, [])
})

test('CLI: separe pull settings, separe deploy --only settings (over HTTP a token\'s push waits for a person; locally: confirmation, --yes, --dry-run, problems)', async () => {
  const lines: string[] = []
  const fetch = async (url: string, init?: RequestInit) => h.http.request(url, init)
  const target = ['--url', 'http://cms.test', '--project', h.pid, '--token', admin]
  // Status lines go to `out`, problems to standard error: both are kept in `lines`.
  const run = async (cli: typeof deployCli, args: string[], extra: Record<string, unknown> = {}) => {
    const write = process.stderr.write
    process.stderr.write = ((t: string) => { lines.push(String(t)); return true }) as typeof process.stderr.write
    try { return await cli(args, { fetch, cwd: tmp, out: (t) => lines.push(t), ...extra }) } finally { process.stderr.write = write }
  }
  // Without --url: in-process on this machine (the server CLI, not an agent).
  const deploy = (args: string[], extra?: Record<string, unknown>) => run(deployCli, ['--only', 'settings', ...args, '--project', h.pid], { app: h.app, ...extra })
  const file = join(tmp, 'separe.settings.json')
  assert.equal(await run(pullCli, ['settings', ...target]), 0, lines.join('\n'))
  assert.match(lines.join(' ').replace(/\s+/g, ' '), /Wrote separe\.settings\.json .*no secrets/)
  const saved = readFileSync(file, 'utf8')
  for (const s of SECRETS) assert.ok(!saved.includes(s), `file: no ${s}`)
  // TES-856: over HTTP a token is an agent: applying a settings file (its dry run too) waits for a person in Tasks,
  // so the command stops with approval_required and nothing is saved.
  lines.length = 0
  const waiting = () => agents(h.app).credentials.approvals(h.pid, { status: 'pending' }).filter((r) => r.tool === 'call_api' && JSON.stringify(r.args).includes('/settings-file')).length
  const before = waiting()
  assert.equal(await run(deployCli, ['--only', 'settings', '--dry-run', ...target]), 1)
  assert.match(lines.join('\n'), /approval/)
  assert.equal(waiting(), before + 1, 'the call waits in Tasks')
  lines.length = 0
  assert.equal(await deploy(['--dry-run']), 0, lines.join('\n'))
  assert.match(lines.join('\n'), /Up to date/)
  const f = JSON.parse(saved)
  f.settings.cache.maxAge = 300
  writeFileSync(file, JSON.stringify(f))
  lines.length = 0
  assert.equal(await deploy(['--dry-run']), 0)
  assert.match(lines.join('\n'), /~ settings\.cache\.maxAge: 120 → 300/)
  assert.equal(h.app.project(h.pid).settings.cache!.maxAge, 120, '--dry-run writes nothing')
  lines.length = 0
  assert.equal(await run(deployCli, ['--only', 'settings', '--yes', ...target]), 1, 'over HTTP the token\'s push waits for a person')
  assert.match(lines.join('\n'), /approval/)
  assert.equal(h.app.project(h.pid).settings.cache!.maxAge, 120)
  // Without a terminal and without --yes: refused.
  lines.length = 0
  assert.equal(await deploy([]), 1)
  assert.match(lines.join('\n'), /confirmation_required|needs a confirmation/)
  assert.equal(h.app.project(h.pid).settings.cache!.maxAge, 120)
  // A person says no, then yes.
  assert.equal(await deploy([], { confirm: async () => false }), 1)
  assert.equal(h.app.project(h.pid).settings.cache!.maxAge, 120)
  lines.length = 0
  assert.equal(await deploy(['--yes']), 0, lines.join('\n'))
  assert.equal(h.app.project(h.pid).settings.cache!.maxAge, 300)
  // A broken file lists its problems and exits 1.
  writeFileSync(file, JSON.stringify({ ...f, colour: 'red' }))
  lines.length = 0
  assert.equal(await deploy(['--yes']), 1)
  assert.match(lines.join('\n'), /problems?:[\s\S]*colour: Unknown key[\s\S]*Nothing was saved/)
  writeFileSync(file, '{not json')
  assert.equal(await deploy(['--dry-run']), 1)
  // An editor's token is refused.
  lines.length = 0
  assert.equal(await run(pullCli, ['settings', '--url', 'http://cms.test', '--project', h.pid, '--token', editor, '--out', 'x.json']), 1)
  assert.match(lines.join('\n'), /403/)
  assert.equal(await run(pullCli, ['nope', ...target]), 1)
})

test('CLI without --url: in-process on this machine (the server CLI), as the instance admin', async () => {
  const lines: string[] = []
  const out = join(tmp, 'local.json')
  assert.equal(await pullCli(['settings', '--project', h.pid, '--out', 'local.json'], { app: h.app, cwd: tmp, out: (l) => lines.push(l) }), 0, lines.join('\n'))
  const f = JSON.parse(readFileSync(out, 'utf8'))
  assert.equal(f.format, 'separe-project-settings')
  for (const s of SECRETS) assert.ok(!JSON.stringify(f).includes(s))
  // A config that names the file: the deploy reads it (a dry run, JSON).
  writeFileSync(join(tmp, 'separe.config.json'), JSON.stringify({ settings: 'local.json' }))
  lines.length = 0
  try {
    assert.equal(await deployCli(['--only', 'settings', '--dry-run', '--json', '--project', h.pid], { app: h.app, cwd: tmp, out: (l) => lines.push(l) }), 0, lines.join('\n'))
  } finally { rmSync(join(tmp, 'separe.config.json')) }
  assert.deepEqual(JSON.parse(lines.join('')).parts.settings.changes, [])
})

test('review: a generic CDN purge URL is not pulled (it may carry a key), and pushing keeps it', async () => {
  const set = await h.call('PATCH', A, { body: { settings: { cache: { purge: { provider: 'generic', url: 'https://purge.example.com/hook?key=PURGE-URL-SECRET', headers: { 'X-Purge-Key': 'env:CF_PURGE_TOKEN' } } } } } })
  assert.equal(set.status, 200, set.text)
  const f = (await pull()).json
  assert.ok(!JSON.stringify(f).includes('PURGE-URL-SECRET'))
  assert.equal(f.settings.cache.purge.url, undefined)
  assert.deepEqual((await push(f, '?dryRun=true')).json.changes, [])
  assert.equal((await push(f)).status, 200)
  assert.equal((h.app.project(h.pid).settings.cache!.purge as any).url, 'https://purge.example.com/hook?key=PURGE-URL-SECRET')
})

test('review: ids of the other project (alert webhooks, image assets) are dropped on push, with a warning', async () => {
  const hookId = h.app.admin.hooks(h.pid)[0].id
  assert.equal((await h.call('PATCH', A, { body: { settings: { analytics: { alerts: { webhooks: [hookId] } } } } })).status, 200)
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const up = await h.call('POST', `/p/${h.pid}/v1/assets/images/production`, { token: admin, raw: PNG, headers: { 'content-type': 'image/png' } })
  assert.ok(up.status < 300, up.text)
  const assetId = (up.json.document ?? up.json)._id
  const plug = await h.call('PUT', `${A}/plugins/crm/settings/general`, { body: { values: { listName: 'Leads', batch: 25, logo: { _type: 'image', asset: { _type: 'reference', _ref: assetId } } } } })
  assert.equal(plug.status, 200, plug.text)
  const f = (await pull()).json
  assert.deepEqual(f.settings.analytics.alerts.webhooks, [hookId])
  assert.equal(f.plugins.crm.options.logo.asset._ref, assetId)
  // The same project: nothing to drop.
  const same = await push(f, '?dryRun=true')
  assert.deepEqual(same.json.changes, [])
  assert.deepEqual(same.json.warnings.filter((w: string) => /dropped/.test(w)), [])
  // Another project: both are dropped, said so, and the push goes through.
  const b = await h.call('POST', '/v1/projects', { body: { name: 'Client C' } })
  const pidC = b.json.project.id
  assert.equal((await h.call('POST', `/v1/projects/${pidC}/datasets`, { body: { name: 'staging', visibility: 'private' } })).status, 201)
  f.webhooks = []
  const noUrl = await push(f, '?dryRun=true', pidC)
  assert.equal(noUrl.status, 422, 'a generic purge needs its URL in a new project')
  assert.match(JSON.stringify(noUrl.json.error.details.problems), /purge\.url/)
  f.settings.cache.purge.url = 'https://purge.client-c.test/hook'
  const r = await push(f, '?dryRun=true', pidC)
  assert.equal(r.status, 200, r.text)
  assert.ok(r.json.warnings.some((w: string) => /analytics\.alerts\.webhooks.*dropped/.test(w)), JSON.stringify(r.json.warnings))
  assert.ok(r.json.warnings.some((w: string) => /plugins\.crm\.options\.logo.*dropped/.test(w)), JSON.stringify(r.json.warnings))
  assert.ok(!JSON.stringify(r.json.changes).includes(hookId))
  assert.ok(!JSON.stringify(r.json.changes).includes(assetId))
  const real = await push(f, '', pidC)
  assert.equal(real.status, 200, real.text)
})

// TES-531: form settings, AI settings (never a key), data retention and shared saved views.
const project = async (name: string) => {
  const r = await h.call('POST', '/v1/projects', { body: { name } })
  assert.equal(r.status, 201, r.text)
  const pid = r.json.project.id as string
  const s = await h.call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'owner', type: 'reference', to: [{ type: 'post' }] }] }] } } })
  assert.equal(s.status, 200, s.text)
  assert.equal((await h.call('PUT', `/v1/projects/${pid}/schema/owner`, { body: { owner: 'live' } })).status, 200)
  const f = await h.call('POST', `/v1/projects/${pid}/forms`, { body: { title: 'Contact', fields: [{ name: 'email', type: 'email', required: true }] } })
  assert.equal(f.status, 201, f.text)
  return { pid, form: f.json.types[0].name as string }
}

test('TES-531: forms, AI, data retention and shared views travel to another project; personal views and keys do not', async () => {
  const src = await project('Agency source')
  const dst = await project('Agency target')
  const S = `/v1/projects/${src.pid}`
  const ok = async (r: Promise<any>, status = 200) => { const x = await r; assert.equal(x.status, status, x.text); return x.json }
  await ok(h.call('PATCH', `${S}/forms/${src.form}`, { body: { notify: { emails: ['team@agency.test'], webhook: false }, origins: ['https://site.test'], retentionDays: 30, captcha: { provider: 'turnstile', secretEnv: 'TURNSTILE_SECRET' } } }))
  await ok(h.call('POST', `${S}/roles`, { body: { name: 'Writers', permissions: ['content:read', 'content:write'] } }), 201)
  await ok(h.call('PATCH', `${S}/ai`, { body: { enabled: true, roles: ['owner', 'admin', 'Writers'] } }))
  // TES-551: the assistant agent and the project's instructions travel in the ai section too.
  await ok(h.call('PUT', `${S}/ai/agents/assistant`, { body: { enabled: true, name: 'Helper' } }))
  await ok(h.call('POST', `${S}/ai/instructions`, { body: { slug: 'tone', title: 'Tone', body: 'Friendly and short.' } }), 201)
  await ok(h.call('POST', `${S}/ai/instructions`, { body: { level: 'agent', agent: 'actions', slug: 'persona', title: 'Persona', body: 'Be brief.' } }), 201)
  await ok(h.call('PATCH', `${S}/retention`, { body: { activity: 120, history: 60, historyKeepLast: 20, ai: 30 } }))
  const view = { type: 'post', name: 'My posts', kind: 'table', sort: [{ field: 'title', dir: 'asc' }], filter: [{ field: 'owner', op: '==', value: '@me' }] }
  await ok(h.call('PUT', `/v1/views/documents/my-posts?scope=project:${src.pid}&dataset=production`, { body: view }), 201)
  await ok(h.call('PUT', `/v1/views/documents/scratch?scope=project:${src.pid}&dataset=production`, { body: { type: 'post', name: 'Scratch', kind: 'table', personal: true } }), 201)

  const file = (await pull(src.pid)).json
  assert.deepEqual(file.forms[src.form].notify, { emails: ['team@agency.test'], webhook: false })
  assert.equal(file.forms[src.form].captcha.secretEnv, 'TURNSTILE_SECRET', 'the name of a variable is not a secret')
  assert.equal(file.forms[src.form].retentionDays, 30)
  assert.deepEqual(file.ai.roles, ['owner', 'admin', 'Writers'], 'custom roles by name, not by id')
  assert.deepEqual(file.ai.agents.assistant, { name: 'Helper', enabled: true })
  assert.deepEqual(file.ai.instructions.map((i: any) => `${i.level}:${i.slug}`).sort(), ['agent:persona', 'project:tone'])
  assert.equal(file.ai.logRetentionDays, undefined, 'the AI log retention is in "retention"')
  assert.deepEqual({ ...file.retention, email: undefined }, { activity: 120, ai: 30, email: undefined, history: 60, historyKeepLast: 20 }, 'analytics is off here: not listed')
  assert.deepEqual(file.views.map((v: any) => [v.dataset, v.id]), [['production', 'my-posts']], 'shared views only')
  assert.deepEqual(file.views[0].filter, view.filter, 'filter values travel unchanged')
  assert.equal(file.views[0].createdBy, undefined)
  assert.deepEqual((await push(file, '?dryRun=true', src.pid)).json.changes, [], 'the project\'s own file changes nothing')

  const dry = await push(file, '?dryRun=true', dst.pid)
  assert.equal(dry.status, 200, dry.text)
  const paths = dry.json.changes.map((c: any) => `${c.action} ${c.path}`)
  for (const want of [`set forms.${dst.form}.notify.emails`, `set forms.${dst.form}.notify.webhook`, `set forms.${dst.form}.captcha`, `set forms.${dst.form}.retentionDays`, 'create roles["Writers"]', 'set ai.enabled', 'set ai.roles',
    'set ai.agents.assistant.name', 'set ai.agents.assistant.enabled', 'create ai.instructions["project:tone"]', 'create ai.instructions["agent:actions:persona"]', 'set retention.activity', 'set retention.history', 'set retention.historyKeepLast', 'set retention.ai', 'create views["my-posts" in production]']) {
    assert.ok(paths.includes(want), `${want} in ${JSON.stringify(paths)}`)
  }
  const r = await push(file, '', dst.pid)
  assert.equal(r.status, 200, r.text)
  assert.ok(r.json.applied.indexOf('roles["Writers"]') < r.json.applied.indexOf('ai'), 'the role exists before the AI settings name it')
  const D = h.app.project(dst.pid).settings
  assert.deepEqual(D.forms![dst.form].notify, { emails: ['team@agency.test'], webhook: false })
  assert.equal(D.forms![dst.form].captcha!.secretEnv, 'TURNSTILE_SECRET')
  const writers = h.app.identity.store.roleByName(dst.pid, 'Writers')!
  assert.deepEqual((D.ai as any).roles, ['owner', 'admin', writers.id], 'the name resolves to the target\'s role id')
  assert.equal(builtinAgent(h.app, dst.pid, 'assistant').name, 'Helper')
  const persona = (await h.call('GET', `/v1/projects/${dst.pid}/ai/instructions?agent=actions`)).json.instructions.find((i: any) => i.slug === 'persona')
  assert.equal(persona?.body, 'Be brief.', 'the persona instruction travelled')
  assert.equal((D.ai as any).logRetentionDays, 30)
  assert.equal(D.activity!.retentionDays, 120)
  assert.equal(D.history!.days, 60)
  assert.equal(D.history!.keepLast, 20)
  const views = (await h.call('GET', `/v1/views/documents?scope=project:${dst.pid}&dataset=production&type=post`)).json.views
  const copied = views.find((v: any) => v.id === 'my-posts')
  assert.ok(copied && !copied.personal, JSON.stringify(views))
  assert.deepEqual(copied.filter, view.filter)
  assert.ok(!views.some((v: any) => v.id === 'scratch'))
  assert.deepEqual((await push(file, '?dryRun=true', dst.pid)).json.changes, [], 'pushing again changes nothing')
  // A changed view is replaced, never deleted; a view the file leaves out stays.
  file.views[0].name = 'Mine'
  assert.deepEqual((await push(file, '?dryRun=true', dst.pid)).json.changes.map((c: any) => `${c.action} ${c.path}`), ['update views["my-posts" in production].name'])
})

test('TES-531: the new sections are checked first: secrets, unknown keys and forms, personal views, instance-only AI keys', async () => {
  const src = await project('Checks')
  const file = (await pull(src.pid)).json
  const before = JSON.stringify(h.app.project(src.pid).settings)
  file.forms[src.form] = { captcha: { provider: 'turnstile', secretEnv: 'X', secret: 'leak-0123' }, colour: 'red' }
  file.forms.nope = { retentionDays: 3 }
  file.ai.logRetentionDays = 7
  file.ai.models = [{ provider: 'openrouter', model: 'x', apiKey: 'sk-leak' }]
  file.retention.bogus = 1
  file.views.push({ dataset: 'production', id: 'p', type: 'post', name: 'P', kind: 'table', personal: true }, { dataset: 'missing', id: 'q', type: 'post', name: 'Q' }, { dataset: 'production', id: 'bad', type: 'nope', name: 'Bad', kind: 'table' })
  const r = await push(file, '?dryRun=true', src.pid)
  assert.equal(r.status, 422, r.text)
  const got = r.json.error.details.problems.map((p: any) => `${p.code} ${p.path}`)
  for (const want of [`secret_in_file forms.${src.form}`, `unknown_key forms.${src.form}.colour`, 'form_not_found forms.nope', 'unknown_key ai.logRetentionDays', 'secret_in_file ai',
    'unknown_key retention.bogus', 'invalid views[0].personal', 'not_found views[1].dataset', 'not_found views[2]']) assert.ok(got.includes(want), `${want} in ${JSON.stringify(got)}`)
  assert.ok(!JSON.stringify(r.json).includes('sk-leak') && !JSON.stringify(r.json).includes('leak-0123'), 'problems never echo a secret')
  assert.equal(JSON.stringify(h.app.project(src.pid).settings), before, 'nothing written')
  // A project admin who is not an instance admin cannot switch AI on, nor change how long the AI log is kept.
  const clean = (await pull(src.pid)).json
  clean.ai.enabled = !clean.ai.enabled
  clean.retention.ai = 45
  // A person in the Studio (an API token is an agent: its settings-file push waits for approval, TES-856).
  const padmin = await h.member('checks-admin@sec.test', 'admin', src.pid)
  const denied = await h.call('PUT', `/v1/projects/${src.pid}/settings-file?dryRun=true`, { body: clean, cookie: padmin.cookie, csrf: padmin.csrf })
  assert.equal(denied.status, 422, denied.text)
  const codes = denied.json.error.details.problems.map((p: any) => `${p.code} ${p.path}`)
  assert.ok(codes.includes('forbidden ai') && codes.includes('forbidden retention'), JSON.stringify(codes))
  // A section of a module that is off is refused with the way to turn it on.
  assert.equal((await h.call('PATCH', `/v1/projects/${src.pid}/modules`, { body: { modules: { forms: false } } })).status, 200)
  const off = await push({ format: 'separe-project-settings', version: 1, forms: { [src.form]: { retentionDays: 5 } } }, '?dryRun=true', src.pid)
  assert.equal(off.json.error.details.problems[0].code, 'module_disabled', off.text)
  assert.equal((await pull(src.pid)).json.forms, undefined, 'no forms section while the module is off')
})

test('TES-965: a file that still has ai.suggestions is refused with a hint; without the key it deploys', async () => {
  const src = await project('Suggestions source')
  const file = (await pull(src.pid)).json
  assert.equal('suggestions' in file.ai, false)
  const r = await push({ ...file, ai: { ...file.ai, suggestions: [] } }, '?dryRun=true', src.pid)
  assert.equal(r.status, 422, r.text)
  assert.deepEqual(r.json.error.details.problems.map((p: any) => [p.path, p.code]), [['ai.suggestions', 'unknown_key']])
  assert.match(r.json.error.details.problems[0].hint, /Leave suggestions out/)
  assert.equal((await push(file, '?dryRun=true', src.pid)).status, 200)
})

test('TES-819: the digest agent (Digest summaries) travels in ai.agents while the notifications module is on', async () => {
  const src = await project('Digest agent source')
  const dst = await project('Digest agent target')
  assert.equal((await pull(src.pid)).json.ai.agents.digest, undefined, 'not in the file while the module is off')
  assert.equal((await h.call('PATCH', '/v1/instance/modules', { body: { modules: { notifications: true } } })).status, 200)
  try {
    assert.equal((await h.call('PUT', `/v1/projects/${src.pid}/ai/agents/digest`, { body: { enabled: false } })).status, 200)
    const file = (await pull(src.pid)).json
    assert.deepEqual(Object.keys(file.ai.agents).sort(), ['actions', 'assistant', 'digest'])
    assert.deepEqual(file.ai.agents.digest, { enabled: false }, 'TES-966: its name is fixed, so the file has none')
    const dry = await push(file, '?dryRun=true', dst.pid)
    assert.equal(dry.status, 200, dry.text)
    const paths = dry.json.changes.map((c: any) => `${c.action} ${c.path}`)
    assert.ok(paths.includes('set ai.agents.digest.enabled'), JSON.stringify(paths))
    // A file that carries the fixed name is fine; another name is refused before anything is written.
    const named = (name: string) => push({ format: 'separe-project-settings', version: 1, ai: { agents: { digest: { name } } } }, '?dryRun=true', dst.pid)
    assert.deepEqual((await named('Digest summaries')).json.changes, [])
    const renamed = await named('Weekly summaries')
    assert.equal(renamed.status, 422, renamed.text)
    assert.equal(renamed.json.error.details.problems[0].path, 'ai.agents.digest')
    assert.match(renamed.json.error.details.problems[0].hint, /name/)
    assert.equal((await push(file, '', dst.pid)).status, 200)
    assert.deepEqual([builtinAgent(h.app, dst.pid, 'digest').name, builtinAgent(h.app, dst.pid, 'digest').enabled], ['Digest summaries', false])
    assert.deepEqual((await push(file, '?dryRun=true', dst.pid)).json.changes, [], 'pushed again: nothing to change')
    // The module off in the target: refused, with the way to turn it on in the file.
    assert.equal((await h.call('PATCH', `/v1/projects/${dst.pid}/modules`, { body: { modules: { notifications: false } } })).status, 200)
    const off = await push({ format: 'separe-project-settings', version: 1, ai: { agents: { digest: { enabled: true } } } }, '?dryRun=true', dst.pid)
    assert.equal(off.json.error.details.problems[0].path, 'ai.agents.digest', off.text)
    assert.equal(off.json.error.details.problems[0].code, 'module_disabled')
    assert.match(off.json.error.details.problems[0].hint, /"modules": \{ "notifications": true/)
    const unknown = await push({ format: 'separe-project-settings', version: 1, ai: { agents: { helper: { enabled: true } } } }, '?dryRun=true', src.pid)
    assert.equal(unknown.json.error.details.problems[0].code, 'unknown_key')
    assert.match(unknown.json.error.details.problems[0].hint, /digest/)
  } finally {
    await h.call('PATCH', '/v1/instance/modules', { body: { modules: { notifications: false } } })
  }
})

test('TES-531 review: a push plans against the modules the file leaves on (on with its section works, off with changes is refused)', async () => {
  const src = await project('Modules source')
  const dst = await project('Modules target')
  assert.equal((await h.call('PUT', `/v1/projects/${src.pid}/ai/agents/assistant`, { body: { name: 'Helper' } })).status, 200)
  assert.equal((await h.call('PATCH', `/v1/projects/${dst.pid}/modules`, { body: { modules: { ai: false } } })).status, 200)
  // The agency case: the source has AI on, the target has it off; the file turns it on and carries the ai section.
  const file = (await pull(src.pid)).json
  file.settings.modules = { ...(file.settings.modules ?? {}), ai: true }
  delete file.retention.ai
  const dry = await push(file, '?dryRun=true', dst.pid)
  assert.equal(dry.status, 200, dry.text)
  const r = await push(file, '', dst.pid)
  assert.equal(r.status, 200, r.text)
  assert.ok(r.json.applied.includes('settings.modules'), JSON.stringify(r.json.applied)) // TES-677: PATCH …/modules
  assert.ok(r.json.applied.indexOf('settings.modules') < r.json.applied.indexOf('ai.agents.assistant'), 'the modules are saved before the section')
  assert.equal(builtinAgent(h.app, dst.pid, 'assistant').name, 'Helper')
  // Off already and not turned on: refused, with the way to turn it on in the file.
  assert.equal((await h.call('PATCH', `/v1/projects/${dst.pid}/modules`, { body: { modules: { ai: false } } })).status, 200)
  const off = await push({ format: 'separe-project-settings', version: 1, ai: { agents: { assistant: { name: 'Other' } } } }, '?dryRun=true', dst.pid)
  assert.equal(off.json.error.details.problems[0].code, 'module_disabled')
  assert.match(off.json.error.details.problems[0].hint, /"modules": \{ "ai": true/)
  // Turning a module off while changing its section: refused before anything is written.
  const f2 = (await pull(src.pid)).json
  f2.settings.modules = { ...(f2.settings.modules ?? {}), forms: false }
  f2.settings.timeZone = 'Europe/Vienna'
  f2.forms[src.form] = { retentionDays: 11 }
  const before = JSON.stringify(h.app.project(src.pid).settings)
  const refused = await push(f2, '', src.pid)
  assert.equal(refused.status, 422, refused.text)
  assert.deepEqual(refused.json.error.details.problems.map((p: any) => `${p.code} ${p.path}`), ['module_disabled forms'])
  assert.match(refused.json.error.details.problems[0].message, /turns the forms module off/)
  assert.equal(JSON.stringify(h.app.project(src.pid).settings), before, 'nothing written')
})

test('TES-531 review: the view limit holds for the whole push; a personal view\'s id is a conflict; notify defaults compare equal', async () => {
  const src = await project('Views limit')
  const file = (await pull(src.pid)).json
  file.settings.timeZone = 'Europe/Vienna'
  file.views = Array.from({ length: 51 }, (_, i) => ({ dataset: 'production', id: `v${i}`, type: 'post', name: `V${i}`, kind: 'table' }))
  const many = await push(file, '', src.pid)
  assert.equal(many.status, 422, many.text)
  const p = many.json.error.details.problems.find((x: any) => x.path === 'views')
  assert.equal(p.code, 'view_invalid')
  assert.match(p.hint, /at most 50 shared views/)
  assert.notEqual(h.app.project(src.pid).settings.timeZone, 'Europe/Vienna', 'nothing written')
  // A personal view with the id of a shared view in the file: never converted.
  assert.ok((await h.call('PUT', `/v1/views/documents/mine?scope=project:${src.pid}&dataset=production`, { body: { type: 'post', name: 'Only me', kind: 'table', personal: true } })).status < 300)
  const f2 = (await pull(src.pid)).json
  f2.views.push({ dataset: 'production', id: 'mine', type: 'post', name: 'Team', kind: 'table' })
  const conflict = await push(f2, '?dryRun=true', src.pid)
  assert.deepEqual(conflict.json.error.details.problems.map((x: any) => `${x.code} ${x.path}`), ['conflict views[0].id'])
  // notify.webhook and includeData: true is the default (stored as absent), so a push converges.
  const f3 = (await pull(src.pid)).json
  f3.forms[src.form].notify = { emails: ['a@b.test'], webhook: true, includeData: true }
  assert.equal((await push(f3, '', src.pid)).status, 200)
  assert.deepEqual((await push(f3, '?dryRun=true', src.pid)).json.changes, [])
  f3.forms[src.form].notify.webhook = false
  assert.deepEqual((await push(f3, '?dryRun=true', src.pid)).json.changes.map((c: any) => c.path), [`forms.${src.form}.notify.webhook`])
})

test('TES-847: notification channels and rules travel by name; secrets only as env: references, set by an instance admin', async () => {
  const ok = async (r: Promise<any>, status = 200) => { const x = await r; assert.equal(x.status, status, x.text); return x.json }
  await ok(h.call('PATCH', '/v1/instance/modules', { body: { modules: { notifications: true } } }))
  process.env.SEPARE_TEST_TEAM_CHAT = 'https://chat.example.test/hook/KEY-IN-ENV-ONLY'
  try {
    const src = await project('Notify source')
    const dst = await project('Notify target')
    const S = `/v1/projects/${src.pid}/notification-channels`
    const mail = (await ok(h.call('POST', S, { body: { name: 'Editors', kind: 'email', addresses: ['editors@agency.test'] } }), 201)).channel
    // A webhook by an env: reference (the owner is an instance admin); its URL is the variable's.
    const chat = (await ok(h.call('POST', S, { body: { name: 'Team chat', kind: 'slack', url: 'env:SEPARE_TEST_TEAM_CHAT' } }), 201)).channel
    assert.equal(chat.secrets.url.set, true)
    assert.equal(chat.target, 'https://chat.example.test/…')
    await ok(h.call('POST', `/v1/projects/${src.pid}/notification-rules`, { body: { name: 'Publishes', filters: { action: ['document.published'] }, channels: [mail.id, chat.id], batchSeconds: 60 } }), 201)

    const file = (await pull(src.pid)).json
    assert.deepEqual(file.notifications.channels.map((c: any) => c.name), ['Editors', 'Team chat'])
    assert.equal(file.notifications.channels[1].url, 'env:SEPARE_TEST_TEAM_CHAT', 'an env: reference travels')
    assert.doesNotMatch(JSON.stringify(file), /KEY-IN-ENV-ONLY/, 'never the value')
    assert.deepEqual(file.notifications.rules[0].channels, ['Editors', 'Team chat'], 'rules name their channels by name')
    assert.equal(file.notifications.rules[0].batchSeconds, 60)

    // To another project: the channels first, then the rule with the new channels' ids.
    const plan = await ok(h.call('PUT', `/v1/projects/${dst.pid}/settings-file?dryRun=true`, { body: file }))
    assert.deepEqual(plan.changes.filter((c: any) => c.section === 'notifications').map((c: any) => `${c.action} ${c.path}`),
      ['create notifications.channels["Editors"]', 'create notifications.channels["Team chat"]', 'create notifications.rules["Publishes"]'])
    await ok(push(file, '', dst.pid))
    const D = `/v1/projects/${dst.pid}`
    const chans = (await ok(h.call('GET', `${D}/notification-channels`))).channels
    const rules = (await ok(h.call('GET', `${D}/notification-rules`))).rules
    assert.deepEqual(rules[0].channels.map((c: any) => c.id).sort(), chans.map((c: any) => c.id).sort())
    // Pushing the same file again changes nothing.
    assert.equal((await ok(push(file, '?dryRun=true', dst.pid))).changes.length, 0)

    // A changed setting updates the channel by name; null keeps the target's secret.
    const edited = structuredClone(file)
    edited.notifications.channels[0].addresses = ['editors@agency.test', 'chief@agency.test']
    edited.notifications.channels[1].url = null
    const r = await ok(push(edited, '', dst.pid))
    assert.deepEqual(r.changes.map((c: any) => c.path), ['notifications.channels["Editors"].addresses'])
    assert.equal((await ok(h.call('GET', `${D}/notification-channels`))).channels.find((c: any) => c.name === 'Team chat').secrets.url.set, true)

    // Refused, every problem at once, nothing written: a plain secret, the Vonage key, an unknown channel name, an unknown key.
    const bad = structuredClone(file)
    bad.notifications.channels[1].url = 'https://chat.example.test/hook/PLAIN-SECRET'
    bad.notifications.channels.push({ name: 'Phones', kind: 'sms', provider: 'vonage', numbers: ['+421900123456'], sender: 'Separe', apiKey: 'abc123' })
    bad.notifications.rules.push({ name: 'Ghost', filters: { action: ['*'] }, channels: ['Nobody'] })
    bad.notifications.extra = true
    const refused = await push(bad, '', dst.pid)
    assert.equal(refused.status, 422)
    const codes = refused.json.error.details.problems.map((p: any) => `${p.path} ${p.code}`)
    assert.ok(codes.includes('notifications.extra unknown_key'), codes.join('; '))
    const shape = await push({ ...bad, notifications: { channels: bad.notifications.channels, rules: bad.notifications.rules } }, '?dryRun=true', dst.pid)
    const all = shape.json.error.details.problems.map((p: any) => `${p.path} ${p.code}`)
    assert.ok(all.includes('notifications.channels[1].url secret_in_file'), all.join('; '))
    assert.ok(all.includes('notifications.channels[2].apiKey secret_in_file'), all.join('; '))
    assert.ok(all.some((x: string) => x.startsWith('notifications.rules[1] invalid_notification_rule')), all.join('; '))
    assert.doesNotMatch(refused.text + shape.text, /PLAIN-SECRET/)

    // A project admin who is not an instance admin may not set an env: reference.
    const third = await project('Notify third')
    // A person in the Studio (API tokens are agents: a settings-file push waits for approval, notification channels are Studio only).
    const admin3 = await h.member('notify-admin@sec.test', 'admin', third.pid)
    const denied = await h.call('PUT', `/v1/projects/${third.pid}/settings-file?dryRun=true`, { body: file, cookie: admin3.cookie, csrf: admin3.csrf })
    assert.equal(denied.status, 422)
    assert.ok(denied.json.error.details.problems.some((p: any) => p.path === 'notifications.channels[1]' && p.code === 'env_reference_forbidden'), denied.text)
    // The same channel through the route: 403.
    const direct = await h.call('POST', `/v1/projects/${third.pid}/notification-channels`, { cookie: admin3.cookie, csrf: admin3.csrf, body: { name: 'Team chat', kind: 'slack', url: 'env:SEPARE_TEST_TEAM_CHAT' } })
    assert.equal(direct.status, 403)
    assert.equal(direct.json.error.code, 'env_reference_forbidden')
  } finally {
    delete process.env.SEPARE_TEST_TEAM_CHAT
    await h.call('PATCH', '/v1/instance/modules', { body: { modules: { notifications: false } } })
  }
})
