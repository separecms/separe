// TES-281 (WS-M), TES-818: automations as code with `separe deploy` and `separe pull automations` (validation, config
// as code, local and --url targets). TES-517: lists, runs, dry runs, enabling and approval tasks go through `separe api`.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-automation-secrets-0123'
import '../src/cli/local-server.ts' // AA: commands without --url run the server in-process (sdk/cli/local-backend.ts)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { securityHarness } from './security-helpers.ts'
import { deployCli, pullCli, type DeployDeps } from '../sdk/cli/deploy.ts'
import { apiCli, apiPath } from '../sdk/cli/api.ts'
import { flat } from './cli-helpers.ts'
import { automationExamples } from './automation-example-helpers.ts'
import type { AutomationDefinition } from '../src/automations/definition/types.ts'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on

const h = await securityHarness()
test.after(() => h.cleanup())
const repo = join(h.dir, 'site')
mkdirSync(join(repo, 'automations'), { recursive: true })
const templates = automationExamples().filter((d) => ['lead-routing', 'weekly-digest', 'notify-on-publish'].includes(d.id)).sort((a, b) => a.id.localeCompare(b.id)).map((definition) => ({ id: definition.id, definition }))
for (const t of templates) writeFileSync(join(repo, 'automations', `${t.id}.json`), JSON.stringify(t.definition, null, 2))

/** `separe deploy --only automations` on this project; the output, and the JSON when --json. */
async function deploy(args: string[], deps: DeployDeps = { app: h.app, cwd: repo }) {
  let out = ''
  const code = await deployCli(['--only', 'automations', ...(args.includes('--url') ? [] : ['--project', h.pid]), ...args], { ...deps, out: (s) => { out += s } })
  let json: any
  try { json = JSON.parse(out) } catch { json = undefined }
  return { code, out, json }
}

/** `separe pull automations`. */
async function pull(args: string[], deps: DeployDeps = { app: h.app, cwd: repo }) {
  let out = ''
  const code = await pullCli(['automations', ...(args.includes('--url') ? [] : ['--project', h.pid]), ...args], { ...deps, out: (s) => { out += s } })
  return { code, out }
}

/** `separe api …`: the printed answer, parsed when it is JSON. */
async function api(args: string[], deps: Parameters<typeof apiCli>[2] = { app: h.app, cwd: repo }) {
  const lines: string[] = []
  const code = await apiCli(args, (l) => { lines.push(l) }, { ...deps, error: (l) => { lines.push(l) } })
  const out = lines.join('\n')
  let json: any
  try { json = JSON.parse(out) } catch { json = undefined }
  return { code, out, json }
}

/** TES-647: a script's call of the management API with fetch (what separe/manage did): the JSON, or a thrown error with status and code. */
const fetchApi = (h: { http: { request: (url: string, init?: RequestInit) => Response | Promise<Response> } }, pid: string, token: string) => async (method: string, path: string, body?: unknown) => {
  const res = await h.http.request(`http://cms.test/v1/projects/${pid}${path}`, { method, headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined })
  const json = await res.json().catch(() => null) as any
  if (!res.ok) throw Object.assign(new Error(json?.error?.message ?? `HTTP ${res.status}`), { status: res.status, code: json?.error?.code, details: json?.error?.details })
  return json
}

test('deploy --dry-run: every automation checked, offline and by the server; problems with paths, codes and a next step', async () => {
  const ok = await deploy(['--dry-run', '--json'])
  assert.equal(ok.code, 0, ok.out)
  assert.deepEqual(ok.json.parts.automations.changes.map((c: any) => [c.id, c.action]), templates.map((t) => [t.id, 'create']))
  const bad = join(h.dir, 'bad-site')
  mkdirSync(join(bad, 'automations'), { recursive: true })
  writeFileSync(join(bad, 'automations', 'bad.json'), JSON.stringify({ ...templates[0].definition, steps: [{ id: 'a', type: 'transform', with: { value: { expr: '$steps.b.x' } } }, { id: 'b', type: 'stop' }] }))
  const refused = await deploy(['--dry-run', '--json'], { app: h.app, cwd: bad })
  assert.equal(refused.code, 1)
  const lines = refused.json.parts.automations.problems.join('\n')
  assert.match(lines, /steps\[0\]\.with\.value {2}step_not_run/)
  assert.match(lines, /Next: Move step "b" before "a"/)
  writeFileSync(join(bad, 'automations', 'bad.json'), '{ nope')
  assert.equal((await deploy(['--dry-run'], { app: h.app, cwd: bad })).code, 1)
  assert.equal((await deploy(['--bogus'])).code, 1)
  assert.equal((await deployCli(['--only', 'nope'], { app: h.app, cwd: repo, out: () => {} })), 1)
  assert.equal((await deployCli(['--help'], { out: () => {} })), 0)
})

test('deploy (local): saves drafts, skips unchanged, --dry-run saves nothing, "enabled": true enables; pull writes the files', async () => {
  const first = await deploy([])
  assert.equal(first.code, 0, first.out)
  for (const t of templates) assert.match(first.out, new RegExp(`created ${t.id} \\(draft\\)`))
  assert.match((await deploy([])).out, /Everything is up to date/)
  const file = join(repo, 'automations', `${templates[0].id}.json`)
  writeFileSync(file, JSON.stringify({ ...templates[0].definition, title: 'Changed' }))
  const dry = await deploy(['--dry-run'])
  assert.match(dry.out, /~ lead-routing {2}update/)
  assert.match(dry.out, /Dry run: nothing was saved/)
  assert.equal((await api(['GET', 'automations/lead-routing'])).json.draft.title, templates[0].definition.title, 'dry run saved nothing')
  const sec = await h.call('PUT', `/v1/projects/${h.pid}/automation-secrets/SLACK_WEBHOOK_URL`, { body: { value: 'https://hooks.example.com/slack' } })
  assert.ok(sec.status < 300, sec.text)
  writeFileSync(file, JSON.stringify({ ...templates[0].definition, title: 'Changed', enabled: true }))
  const en = await deploy([])
  assert.match(en.out, /enabled lead-routing \(version 2\)/)
  // An invalid file stops the whole deploy.
  const zz = join(repo, 'automations', 'zz-bad.json')
  writeFileSync(zz, JSON.stringify({ id: 'zz-bad', title: 'Bad', trigger: { type: 'manual' }, steps: [{ id: 'x', type: 'nope' }] }))
  assert.equal((await deploy([])).code, 1)
  assert.ok(!(await api(['GET', 'automations'])).json.automations.some((a: any) => a.id === 'zz-bad'), 'nothing saved')
  rmSync(zz)
  // Pull writes stable files ("enabled": true for an enabled automation); pulling twice changes nothing.
  const out = join(h.dir, 'pulled')
  const p = await pull(['--out', out])
  assert.equal(p.code, 0, p.out)
  assert.deepEqual(readdirSync(out).sort(), templates.map((t) => `${t.id}.json`).sort())
  const pulled = JSON.parse(readFileSync(join(out, 'lead-routing.json'), 'utf8'))
  assert.equal(pulled.title, 'Changed')
  assert.equal(pulled.enabled, true)
  assert.match(flat((await pull(['--out', out])).out), /0 written, 3 unchanged/)
  // TES-977: --json says what was written.
  writeFileSync(join(out, 'lead-routing.json'), '{}')
  assert.deepEqual(JSON.parse((await pull(['--out', out, '--json'])).out), { part: 'automations', folder: out, written: ['lead-routing.json'], unchanged: templates.map((t) => `${t.id}.json`).filter((f) => f !== 'lead-routing.json').sort() })
})

test('separe api POST automations/dry-run tests a saved automation (TES-818: the CLI\'s test command)', async () => {
  const t = await api(['POST', 'automations/dry-run', '--data', JSON.stringify({ id: 'notify-on-publish', sample: { document: { title: 'Hello' }, documentId: 'p1' } })])
  assert.equal(t.code, 0, t.out)
  assert.equal(t.json.dryRun, true, t.out)
  assert.equal(t.json.status, 'succeeded', t.out)
})

test('separe api (local): relative paths are the project\'s, --data and --query, errors exit 1 with the code', async () => {
  const l = await api(['GET', 'automations'])
  assert.equal(l.code, 0, l.out)
  const lead = l.json.automations.find((a: any) => a.id === 'lead-routing')
  assert.equal(lead.enabled && lead.activeVersion, 2)
  assert.equal((await api(['get', `/v1/projects/{project}/automations/lead-routing`])).json.draftVersion, 2, 'an absolute path with {project}; the method in any case')
  assert.equal((await api(['PATCH', 'automations/lead-routing', '--data', '{"enabled": false}'])).json.enabled, false)
  assert.equal((await api(['PATCH', 'automations/lead-routing', '--data', '{"enabled": true}'])).json.activeVersion, 2)
  // A manual automation from a file: push, enable, run, runs.
  writeFileSync(join(repo, 'automations', 'by-hand.json'), JSON.stringify({ id: 'by-hand', title: 'By hand', trigger: { type: 'manual' }, steps: [{ id: 'note', type: 'set', with: { note: { expr: '$trigger.input.note' } } }] }))
  writeFileSync(join(repo, 'automations', 'by-hand.json'), JSON.stringify({ id: 'by-hand', title: 'By hand', enabled: true, trigger: { type: 'manual' }, steps: [{ id: 'note', type: 'set', with: { note: { expr: '$trigger.input.note' } } }] }))
  assert.equal((await deploy([])).code, 0)
  writeFileSync(join(repo, 'input.json'), JSON.stringify({ input: { note: 'hi' } }))
  const run = await api(['POST', 'automations/by-hand/run', '--data', '@input.json'])
  assert.equal(run.json.status, 'succeeded', run.out)
  const piped = await api(['POST', 'automations/by-hand/run', '--data', '-'], { app: h.app, cwd: repo, stdin: () => '{"input":{"note":"from stdin"}}' })
  assert.equal(piped.json.status, 'succeeded', piped.out)
  const runs = await api(['GET', 'automation-runs?automationId=by-hand', '--query', 'status=succeeded', '-q', 'pageSize=1'])
  assert.equal(runs.json.runs.length, 1)
  assert.equal(runs.json.total, 2)
  assert.equal(runs.json.runs[0].automationId, 'by-hand')
  const refused = await api(['POST', 'automations/lead-routing/run'])
  assert.equal(refused.code, 1)
  assert.match(refused.out, /trigger_not_manual/, 'form automations do not start on request')
  const missing = await api(['GET', 'automations/nope'])
  assert.equal(missing.code, 1)
  assert.match(missing.out, /not_found · HTTP 404/)
  // An instance route, as the instance admin of this data directory.
  assert.ok((await api(['GET', '/v1/instance/users'])).json.users.length >= 1)
  const file = join(h.dir, 'out', 'automations.json')
  assert.equal((await api(['GET', 'automations', '--out', file])).code, 0)
  assert.ok(JSON.parse(readFileSync(file, 'utf8')).automations.length >= 4)
})

test('separe api: usage errors', async () => {
  assert.equal((await api([])).code, 1)
  assert.equal((await api(['--help'])).code, 0)
  assert.match((await api(['--help'])).out, /separe api <METHOD> <path>/)
  for (const bad of [['FETCH', 'automations'], ['GET'], ['GET', 'a', 'b'], ['GET', 'automations', '--data', '{}'], ['POST', 'automations/x/run', '--data', '{bad'], ['GET', 'automations', '--query', 'novalue'], ['GET', 'https://cms.test/v1/x'], ['GET', 'automations', '--bogus']]) {
    assert.equal((await api(bad)).code, 1, bad.join(' '))
  }
  assert.deepEqual(apiPath('members?role=editor&q=a%20b', () => 'p 1'), { path: '/v1/projects/p%201/members', query: { role: 'editor', q: 'a b' } })
  assert.deepEqual(apiPath('/p/{project}/v1/data/query/production/', () => 'p1'), { path: '/p/p1/v1/data/query/production', query: {} })
  assert.equal(apiPath('/v1/instance/users', () => { throw new Error('an instance route needs no project') }).path, '/v1/instance/users')
})

test('cli: --url targets a remote server with a token; errors carry the hint', async () => {
  const tok = await h.token(['automations:read'])
  const deps = { cwd: repo, fetch: (u: string, i?: RequestInit) => Promise.resolve(h.http.request(u, i)) }
  const l = await api(['GET', 'automations', '--url', 'http://cms.test', '--project', h.pid, '--token', tok], deps)
  assert.equal(l.code, 0, l.out)
  assert.ok(l.json.automations.some((a: any) => a.id === 'lead-routing'))
  const write = await api(['PATCH', 'automations/lead-routing', '--data', '{"enabled": false}', '--url', 'http://cms.test', '--project', h.pid, '--token', tok], deps)
  assert.equal(write.code, 1)
  assert.match(write.out, /forbidden · HTTP 403/)
  const instance = await api(['GET', '/v1/instance/users', '--url', 'http://cms.test', '--token', tok], deps)
  assert.equal(instance.code, 1, 'a project token is no instance admin; the route needs no --project')
  assert.match(instance.out, /HTTP 40[13]/)
  const noProject = await api(['GET', 'automations', '--url', 'http://cms.test', '--token', tok], deps)
  assert.match(noProject.out, /No project/)
  const anonymous = await api(['GET', 'automations', '--url', 'http://cms.test', '--project', h.pid], deps)
  assert.equal(anonymous.code, 1)
  assert.match(anonymous.out, /HTTP 401/)
  assert.match(anonymous.out, /Next: /)
  mkdirSync(join(h.dir, 'remote'))
  mkdirSync(join(h.dir, 'remote', 'automations'))
  writeFileSync(join(h.dir, 'remote', 'automations', 'new-one.json'), JSON.stringify({ id: 'new-one', title: 'New', trigger: { type: 'manual' }, steps: [{ id: 'a', type: 'stop' }] }))
  const denied = await deploy(['--url', 'http://cms.test', '--project', h.pid, '--token', tok, '--json'], { ...deps, cwd: join(h.dir, 'remote') })
  assert.equal(denied.code, 1)
  assert.equal(denied.json.error.code, 'forbidden', denied.out)
  const noToken = await pull(['--url', 'http://cms.test', '--project', h.pid, '--json'], deps)
  assert.equal(noToken.code, 1)
})

test('deploy: separe.config can ship automations (definitions or a folder); pull writes into the configured folder', async () => {
  const site = join(h.dir, 'config-site')
  mkdirSync(site, { recursive: true })
  const def = { id: 'from-config', title: 'From config', trigger: { type: 'manual' }, steps: [{ id: 'a', type: 'stop' }] }
  writeFileSync(join(site, 'separe.config.json'), JSON.stringify({ projectId: h.pid, automations: [def] }))
  const v = await deploy(['--dry-run'], { app: h.app, cwd: site })
  assert.equal(v.code, 0, v.out)
  assert.match(v.out, /\+ from-config {2}create/)
  assert.match((await deploy([], { app: h.app, cwd: site })).out, /created from-config/)
  writeFileSync(join(site, 'separe.config.json'), JSON.stringify({ projectId: h.pid, automations: 'flows' }))
  mkdirSync(join(site, 'flows'))
  writeFileSync(join(site, 'flows', 'from-config.json'), JSON.stringify({ ...def, title: 'From the flows dir' }))
  assert.match((await deploy([], { app: h.app, cwd: site })).out, /updated from-config/)
  await pull([], { app: h.app, cwd: site })
  assert.ok(readdirSync(join(site, 'flows')).includes('lead-routing.json'), 'pull writes into the configured folder')
})

// ------------------------------------------------------------------------------------------------ SDK

test('0.10: tasks over HTTP (a script with fetch) and from the CLI with separe api', async () => {
  const token = await h.token(['content:read', 'automations:read', 'automations:write', 'automations:run'])
  const j = fetchApi(h, h.pid, token) // TES-647: scripts call the routes with fetch (separe/manage is gone)
  const def: AutomationDefinition = { id: 'sdk-approval', title: 'Approval', trigger: { type: 'mcp' }, steps: [{ id: 'ok', type: 'approval', with: { title: 'Ship it?', assignees: { roles: ['editor'] }, allowAgents: true } }] }
  await j('PUT', `/automations/${def.id}`, { definition: def })
  await j('PATCH', `/automations/${def.id}`, { enabled: true })
  const r1 = await j('POST', `/automations/${def.id}/run`, {})
  assert.equal(r1.status, 'waiting')
  assert.equal(r1.waiting?.kind, 'approval')
  // 0.17: approval steps are tasks of the Tasks queue.
  const open = await j('GET', '/tasks?mine=1&kind=automation_step')
  assert.equal(open.open, 1)
  assert.equal(open.tasks[0].id, `step:${r1.waiting?.taskId}`)
  assert.equal((await j('GET', `/tasks/${encodeURIComponent(open.tasks[0].id)}`)).task.canDecide, true)
  const decided = await j('POST', '/tasks/decide', { ids: [open.tasks[0].id], decision: 'approve', comment: 'sdk' })
  assert.equal(decided.results[0].task.status, 'approved')
  const again = await j('POST', '/tasks/decide', { ids: [open.tasks[0].id], decision: 'reject' })
  assert.equal(again.results[0].error.code, 'task_closed')

  // CLI (local: the instance admin may decide every task).
  const r2 = await j('POST', `/automations/${def.id}/run`, {})
  const id = `step:${r2.waiting!.taskId}`
  const list = await api(['GET', 'tasks', '--query', 'kind=automation_step', '--query', 'mine=1'])
  assert.equal(list.code, 0, list.out)
  assert.deepEqual(list.json.tasks.map((t: any) => t.id), [id])
  const d = await api(['POST', 'tasks/decide', '--data', JSON.stringify({ ids: [id], decision: 'reject', comment: 'not now' })])
  assert.equal(d.code, 0, d.out)
  assert.equal(d.json.results[0].task.details.status, 'rejected')
  assert.equal((await api(['POST', 'tasks/decide', '--data', JSON.stringify({ ids: [id], decision: 'approve' })])).json.results[0].error.code, 'task_closed')
  assert.equal((await api(['GET', 'tasks', '--query', 'kind=automation_step', '--query', 'mine=1'])).json.tasks.length, 0)
  await j('PATCH', `/automations/${def.id}`, { enabled: false })
})
