// 0.17 (TES-312, TES-313): the shared CLI helpers (number flags, lists, the remote client, printError) and the
// regrouped commands that use them: cors, documents, dataset/backup over HTTP, tokens, instance move. 0.30 (TES-313):
// the one target order, and schema, structure pull, the migration adapter and the separe backup target on the client.
import '../src/cli/local-server.ts' // AA: commands without --url run the server in-process (sdk/cli/local-backend.ts)
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { securityHarness } from './security-helpers.ts'
import { flat } from './cli-helpers.ts'
import { numberFlag, list, datasetsFlag } from '../sdk/cli/args.ts'
import { resolveRemote, remoteJson, apiTarget, siteRemote, serverRemote, REMOTE_ENV } from '../sdk/cli/remote.ts'
import { CliError, printError } from '../sdk/cli/tty.ts'
import { retentionFlags, dataopsCli, remoteAdapter } from '../sdk/cli/dataops.ts'
import { schemaCli } from '../sdk/cli/schema.ts'
import { SepareTarget } from '../src/dataops/targets/separe.ts'
import { TargetError } from '../src/dataops/targets/types.ts'
import { corsCli } from '../sdk/cli/cors.ts'
import { documentsCli } from '../sdk/cli/documents.ts'
import { instanceCli } from '../src/cli/instance.ts'
import { CLI_COMMANDS } from '../sdk/cli/commands.ts'
import { agents } from '../src/agent/index.ts'

const h = await securityHarness()
after(() => h.cleanup())
const viaHttp = ((url: string, init?: RequestInit) => h.http.request(url, init)) as (url: string, init?: RequestInit) => Promise<Response>

/** Capture console.log/console.error while `fn` runs. */
async function capture(fn: () => Promise<number>): Promise<{ code: number; out: string }> {
  const lines: string[] = []
  const log = console.log, err = console.error
  console.log = (...a: unknown[]) => { lines.push(a.join(' ')) }
  console.error = (...a: unknown[]) => { lines.push(a.join(' ')) }
  try { return { code: await fn(), out: lines.join('\n') } } finally { console.log = log; console.error = err }
}

test('TES-312: number flags reject NaN, negative, fractional and out-of-range values', () => {
  assert.equal(numberFlag(undefined, '--limit'), undefined)
  assert.equal(numberFlag('7', '--limit'), 7)
  assert.equal(numberFlag('0', '--keep-last'), 0)
  assert.equal(numberFlag('2.5', '--days', { integer: false }), 2.5)
  for (const bad of ['NaN', 'x', '', '-1', '1.5', 'Infinity', true]) assert.throws(() => numberFlag(bad, '--limit'), (e: unknown) => e instanceof CliError && e.code === 'bad_flag' && /--limit must be a whole number/.test(e.message), String(bad))
  assert.throws(() => numberFlag('0', '--days', { min: 1 }), /at least 1/)
  assert.throws(() => numberFlag('4000', '--expires-days', { min: 1, max: 3650 }), /from 1 to 3650/)
  // the backup retention flags go through it
  assert.deepEqual(retentionFlags({ 'keep-last': '3', 'keep-daily': '0' }), { keepLast: 3, keepDaily: 0 })
  assert.equal(retentionFlags({}), undefined)
  assert.throws(() => retentionFlags({ 'keep-weekly': 'NaN' }), /--keep-weekly must be a whole number/)
})

test('TES-312: backup prune and schedule add refuse a NaN retention flag before touching anything', async () => {
  const r = await capture(() => dataopsCli('backup', ['prune', '--project', h.pid, '--keep-last', 'abc']))
  assert.equal(r.code, 1)
  assert.match(r.out, /✖ --keep-last must be a whole number of at least 0, got "abc"/)
  assert.match(r.out, /Next: Pass --keep-last <n>/)
})

test('TES-313: one --datasets parser and one list parser', () => {
  assert.deepEqual(list('a, b,,a'), ['a', 'b'])
  assert.deepEqual(list(['a,b', 'c']), ['a', 'b', 'c'])
  assert.equal(list(undefined), undefined)
  assert.equal(list(true), undefined)
  assert.deepEqual(datasetsFlag({ datasets: ['production', 'staging,x'] }), ['production', 'staging', 'x'])
  assert.deepEqual(datasetsFlag({ dataset: 'staging' }), ['staging'])
  assert.equal(datasetsFlag({}), undefined)
})

test('TES-313: resolveRemote keeps each command\'s env order; flags and the site config win', () => {
  const env = { SEPARE_URL: 'http://env.test/', SEPARE_PROJECT_ID: 'penv', SEPARE_READ_TOKEN: 'read', SEPARE_TOKEN: 'write', CMS_TOKEN: 'cfg' }
  assert.equal(resolveRemote({ values: {}, env }), null, 'no URL order: local')
  const read = resolveRemote({ values: {}, env, envOrder: { url: ['SEPARE_URL'], project: ['SEPARE_PROJECT_ID'], token: ['SEPARE_READ_TOKEN', 'SEPARE_TOKEN'] } })!
  assert.deepEqual([read.url, read.project, read.token], ['http://env.test', 'penv', 'read'])
  const write = resolveRemote({ values: {}, env, envOrder: { url: ['SEPARE_URL'], token: ['SEPARE_TOKEN'] } })!
  assert.equal(write.token, 'write')
  assert.equal(write.project, undefined)
  const flags = resolveRemote({ values: { url: 'http://flag.test', project: 'pf', token: 't' }, env, envOrder: { url: ['SEPARE_URL'], token: ['SEPARE_TOKEN'] } })!
  assert.deepEqual([flags.url, flags.project, flags.token], ['http://flag.test', 'pf', 't'])
  const cfg = resolveRemote({ values: {}, env, config: { url: 'http://cfg.test', projectId: 'pc', tokenEnv: 'CMS_TOKEN' }, envOrder: { url: ['SEPARE_URL'], token: ['SEPARE_TOKEN'] } })!
  assert.deepEqual([cfg.url, cfg.project, cfg.token, cfg.tokenFrom], ['http://cfg.test', 'pc', 'cfg', '--token or CMS_TOKEN, or run separe login'])
})

test('TES-313: remoteJson throws one CliError with the server\'s status, code and hint; printError prints it once', async () => {
  const r = { url: 'http://cms.test', project: h.pid, token: 'tsk_wrong', tokenFrom: '--token or SEPARE_TOKEN', fetch: viaHttp }
  const e = await remoteJson(r, 'GET', `/v1/projects/${h.pid}/cors`).then(() => null, (x) => x)
  assert.ok(e instanceof CliError)
  assert.equal(e.status, 401)
  assert.doesNotMatch(e.message, /^401 /, 'TES-811: the message is the sentence; status and code are fields')
  assert.equal(typeof e.code, 'string')
  assert.ok(e.hint, 'a 401 always carries a hint')
  const unreachable = await remoteJson({ ...r, fetch: async () => { throw new Error('ECONNREFUSED') } }, 'GET', '/x').then(() => null, (x) => x)
  assert.equal(unreachable.code, 'unreachable')
  const lines: string[] = []
  printError(new CliError('Bad thing', { hint: 'Do this', details: { issues: [{ level: 'error', path: 'a.b', code: 'x', message: 'broken' }], ids: ['d1', 'd2'] } }), { print: (l) => lines.push(l) })
  assert.deepEqual(lines, ['✖ Bad thing', '  ✖ a.b  x: broken', '  d1, d2', '  Next: Do this'])
  const json: string[] = []
  printError(new CliError('Bad', { code: 'bad_flag' }), { json: true, print: (l) => json.push(l) })
  assert.deepEqual(JSON.parse(json[0]), { error: { code: 'bad_flag', message: 'Bad' } })
  // TES-811: the HTTP status of a server's answer is a field of the JSON error (and, TES-818, the muted last line).
  json.length = 0
  printError(e, { json: true, print: (l) => json.push(l) })
  const shape = JSON.parse(json[0]).error
  assert.deepEqual([shape.status, typeof shape.code, shape.message === e.message], [401, 'string', true])
  lines.length = 0
  printError(e, { print: (l) => lines.push(l) })
  assert.equal(lines[0], `✖ ${e.message}`)
  assert.equal(lines.at(-1), `  ${e.code} · HTTP 401`)
})

test('TES-702: printError prints the details of an error answer: one line per validation issue (at most 20), other shapes compactly', () => {
  const issue = (n: number, extra: Record<string, unknown> = {}) => ({ documentId: 'siteSettings', path: `seo.kind${n || ''}`, keyedPath: 'seo.kind', code: 'not_in_list', level: 'error', message: 'Value is not one of the allowed options', hint: 'Allowed: organization, person', ...extra })
  // TES-811, TES-818: the sentence first, the details, the next step, then the code (and the HTTP status) muted; wrapped.
  const run = (details: unknown, json = false) => { const lines: string[] = []; printError(new CliError('siteSettings has 1 error', { code: 'validation_failed', status: 422, hint: 'Fix the listed paths', details }), { print: (l) => lines.push(l), json, width: 120 }); return lines }
  // The hint of an issue on a line of its own under it.
  assert.deepEqual(run([issue(0)]), ['✖ siteSettings has 1 error', '  seo.kind: Value is not one of the allowed options (not_in_list)', '      hint: Allowed: organization, person', '  Next: Fix the listed paths', '  validation_failed · HTTP 422'])
  const many = run(Array.from({ length: 25 }, (_, i) => issue(i + 1)))
  assert.equal(many.length, 1 + 1 + 20 * 2 + 1 + 1)
  assert.equal(many.at(-3), '  … and 5 more (--json prints them all)')
  // Several documents: each line names its document.
  assert.equal(run([issue(0), issue(0, { documentId: 'other', hint: undefined })])[3], '  other seo.kind: Value is not one of the allowed options (not_in_list)')
  // Strings, objects without a message, and an object of details: readable key: value lines, not raw JSON.
  assert.deepEqual(run(['a', { x: 1 }]).slice(1, 3), ['  a', '  {"x":1}'])
  assert.deepEqual(run({ permission: 'admin' }).slice(1, 2), ['  permission: admin'])
  assert.deepEqual(run({ allowed: ['a', 'b'], limit: 3, nested: { x: 1 } }).slice(1, 4), ['  allowed: a, b', '  limit: 3', '  nested: {"x":1}'])
  assert.deepEqual(run({ errors: [{ path: 'email', message: 'Required' }] }).slice(1, 2), ['  email: Required'])
  // A query error: the query and a caret under the position instead of the details.
  assert.deepEqual(run({ query: '*[_type == ]{title}', pos: 11 }).slice(1, 3), ['    *[_type == ]{title}', '               ^'])
  // --json: the whole error object, every detail.
  const json = JSON.parse(run(Array.from({ length: 25 }, (_, i) => issue(i)), true).join('\n'))
  assert.deepEqual([json.error.code, json.error.details.length, json.error.hint], ['validation_failed', 25, 'Fix the listed paths'])
})

test('TES-702: separe api prints the validation issues of a 422 answer; --json prints the error object', async () => {
  const deployed = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'card', type: 'document', fields: [{ name: 'kind', type: 'string', options: { list: ['organization', 'person'] } }] },
  ] } } })
  assert.equal(deployed.status, 200, deployed.text)
  const { apiCli } = await import('../sdk/cli/api.ts')
  const run = async (extra: string[] = []) => {
    const out: string[] = [], err: string[] = []
    const code = await apiCli(['POST', '/p/{project}/v1/data/actions/production', '--project', h.pid, ...extra, '--data', JSON.stringify({ actions: [
      { actionType: 'sanity.action.document.create', publishedId: 'card-1', attributes: { _type: 'card', kind: 'company' } },
      { actionType: 'sanity.action.document.publish', publishedId: 'card-1' },
    ] })], (l) => { out.push(l) }, { app: h.app, cwd: h.dir, error: (l) => { err.push(l) } })
    return { code, out: out.join('\n'), err: err.join('\n') }
  }
  const r = await run()
  assert.equal(r.code, 1)
  assert.match(r.err, /^✖ .+\n[\s\S]*\n {2}validation_failed · HTTP 422\n?$/)
  assert.match(r.err, /\n {2}kind: .+ \(not_in_list\)/)
  const j = await run(['--json'])
  assert.equal(j.code, 1)
  const e = JSON.parse(j.err).error
  assert.equal(e.code, 'validation_failed')
  assert.ok(e.details.some((d: any) => d.path === 'kind' && d.code === 'not_in_list'), j.err)
})

test('cors list|add|remove: local as the instance admin and remote with an admin token (its change waits for a person); a non-admin token is denied', async () => {
  const out: string[] = []
  const errors: string[] = [] // standard error: never mixed into the answer
  const cli = (args: string[], deps: Parameters<typeof corsCli>[2] = { app: h.app, cwd: h.dir }) => corsCli(args, (l) => out.push(l), { error: (l) => errors.push(l), ...deps })
  assert.equal(await cli(['add', 'https://www.example.test/', '--credentials', '--project', h.pid]), 0)
  assert.equal(await cli(['list', '--project', h.pid, '--json']), 0)
  const listed = JSON.parse(out.at(-1)!) as { id: string; origin: string; allowCredentials: boolean }[]
  assert.ok(listed.some((o) => o.origin === 'https://www.example.test' && o.allowCredentials))
  assert.equal(await cli(['add', 'not a url', '--project', h.pid]), 1)
  assert.match(errors.join('\n'), /✖ origin must look like[^\n]*\n {2}bad_request · HTTP 400/)

  const admin = await h.token(['admin'])
  const remote = { fetch: viaHttp, cwd: h.dir }
  // TES-856: over HTTP a token is an agent: removing an origin waits for a person (approval_required, exit 1); once the
  // owner approves it in Tasks, it runs.
  const corsOrigins = async () => (await h.call('GET', `/v1/projects/${h.pid}/cors`)).json.origins.map((o: { origin: string }) => o.origin) as string[]
  errors.length = 0
  assert.equal(await cli(['remove', 'https://www.example.test', '--url', 'http://cms.test', '--project', h.pid, '--token', admin], remote), 1)
  assert.match(errors.join('\n'), /approval_required · HTTP 202/)
  assert.ok((await corsOrigins()).includes('https://www.example.test'), 'not removed yet')
  const held = agents(h.app).credentials.approvals(h.pid, { status: 'pending' }).find((r) => r.tool === 'call_api' && String(r.args.path).includes('/cors/'))!
  assert.ok(held, 'the removal waits in Tasks')
  const decided = await h.call('POST', `/v1/projects/${h.pid}/tasks/decide`, { body: { ids: [`call:${held.id}`], decision: 'approve' } })
  assert.equal(decided.json.ok, 1, decided.text)
  assert.equal((await corsOrigins()).includes('https://www.example.test'), false)
  errors.length = 0
  assert.equal(await cli(['remove', 'https://gone.test', '--url', 'http://cms.test', '--project', h.pid, '--token', admin], remote), 1)
  assert.match(errors.join('\n'), /No CORS origin https:\/\/gone\.test/)

  const reader = await h.token(['content:read'])
  errors.length = 0
  assert.equal(await cli(['list', '--url', 'http://cms.test', '--project', h.pid, '--token', reader], remote), 1)
  assert.match(errors.join('\n'), /forbidden · HTTP 403/)
  assert.match(errors.join('\n'), /Next: /)
  errors.length = 0
  assert.equal(await cli(['list', '--url', 'http://cms.test', '--project', h.pid], remote), 1, 'no token')
  assert.match(errors.join('\n'), /No token: pass --token or SEPARE_TOKEN/)
  // TES-977: `remove --json` prints the origins that are left, and an error is JSON on standard error.
  out.length = 0; errors.length = 0
  assert.equal(await cli(['add', 'https://json.example.test', '--project', h.pid]), 0)
  assert.equal(await cli(['remove', 'https://json.example.test', '--project', h.pid, '--json']), 0)
  assert.ok(!JSON.parse(out.at(-1)!).some((o: { origin: string }) => o.origin === 'https://json.example.test'))
  assert.equal(await cli(['remove', 'https://json.example.test', '--project', h.pid, '--json']), 1)
  assert.equal(JSON.parse(errors.join('\n')).error.code, 'not_found')
  assert.ok(CLI_COMMANDS.find((c) => c.name === 'cors')?.subcommands?.includes('remove'))
})

test('documents query|get through apiTarget (local, as the instance admin); bad input is refused', async () => {
  const schema = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [{ name: 'note', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })
  assert.ok(schema.status < 300, schema.text)
  const m = await h.call('POST', `/p/${h.pid}/v1/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'cli-doc', _type: 'note', title: 'Hello' } }] } })
  assert.ok(m.status < 300, m.text)
  const out: string[] = []
  const cli = (args: string[], deps: Parameters<typeof documentsCli>[2] = { app: h.app, cwd: h.dir, error: (l) => out.push(l) }) => documentsCli(args, (l) => out.push(l), deps)
  const api = await apiTarget({ project: h.pid }, undefined, { app: h.app })
  assert.equal(api.project, h.pid)
  assert.equal(await cli(['get', 'cli-doc', '--project', h.pid, '--dataset', 'production']), 0, out.join('\n'))
  assert.equal(JSON.parse(out.at(-1)!)._id, 'cli-doc')
  assert.equal(await cli(['query', '*[_id == $id][0].title', '--params', '{"id":"cli-doc"}', '--project', h.pid, '--dataset', 'production']), 0, out.join('\n'))
  assert.equal(JSON.parse(out.at(-1)!), 'Hello')
  assert.equal(await cli(['get', 'missing-doc', '--project', h.pid, '--dataset', 'production']), 1)
  assert.equal(await cli(['query', '--project', h.pid]), 1, 'a query is required')
  assert.equal(await cli(['query', '*', '--params', '{nope', '--project', h.pid]), 1)
  assert.match(out.join('\n'), /--params is not valid JSON/)
})

test('documents validate (local) checks private types with the server context, not as type_not_readable (TES-316)', async () => {
  const types = (required: boolean) => [
    { name: 'note', type: 'document', fields: [{ name: 'title', type: 'string' }] }, // from the test above
    { name: 'vnote', type: 'document', fields: [{ name: 'title', type: 'string', ...(required ? { validation: [{ required: true }] } : {}) }] },
    { name: 'vsecret', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'string', ...(required ? { validation: [{ required: true }] } : {}) }] },
  ]
  const deploy = (required: boolean) => h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: types(required) }, force: true } })
  const loose = await deploy(false)
  assert.ok(loose.status < 300, loose.text)
  const docs = [{ _id: 'v-ok', _type: 'vnote', title: 'Fine' }, { _id: 'v-bad', _type: 'vnote' }, { _id: 'v-secret', _type: 'vsecret' }]
  const m = await h.call('POST', `/p/${h.pid}/v1/data/mutate/production`, { body: { mutations: docs.map((d) => ({ createOrReplace: d })) } })
  assert.ok(m.status < 300, m.text)
  const strict = await deploy(true) // the rules arrive after the documents, which stay stored and are reported as invalid
  assert.ok(strict.status < 300, strict.text)
  const out: string[] = []
  assert.equal(await documentsCli(['validate', '--project', h.pid, '--dataset', 'production'], (l) => out.push(l), { app: h.app, cwd: h.dir }), 1, out.join('\n'))
  const text = out.join('\n')
  assert.match(text, /production\/v-bad\s+title/)
  assert.match(text, /production\/v-secret\s+email/)
  assert.doesNotMatch(text, /type_not_readable|v-ok/)
})

test('dataset list and backup list over HTTP (remote mode) use the shared client; a read token cannot list backups', async () => {
  const admin = await h.token(['admin'])
  const prev = globalThis.fetch
  globalThis.fetch = viaHttp as typeof fetch
  try {
    const ds = await capture(() => dataopsCli('dataset', ['list', '--url', 'http://cms.test', '--project', h.pid, '--token', admin, '--json']))
    assert.equal(ds.code, 0, ds.out)
    assert.ok((JSON.parse(ds.out) as { name: string }[]).some((d) => d.name === 'production'))
    const created = await capture(() => dataopsCli('backup', ['create', '--url', 'http://cms.test', '--project', h.pid, '--token', admin, '--label', 'remote']))
    assert.equal(created.code, 0, created.out)
    const listed = await capture(() => dataopsCli('backup', ['list', '--url', 'http://cms.test', '--project', h.pid, '--token', admin]))
    assert.match(listed.out, /remote/)
    const reader = await h.token(['content:read'])
    const denied = await capture(() => dataopsCli('backup', ['list', '--url', 'http://cms.test', '--project', h.pid, '--token', reader]))
    assert.equal(denied.code, 1)
    assert.match(denied.out, /forbidden · HTTP 403/)
    const noProject = await capture(() => dataopsCli('backup', ['list', '--url', 'http://cms.test', '--token', admin]))
    assert.equal(noProject.code, 1)
    assert.match(noProject.out, /remote mode needs --project/)
    const targets = await capture(() => dataopsCli('backup', ['targets', 'list', '--url', 'http://cms.test', '--project', h.pid, '--token', admin]))
    assert.equal(targets.code, 1, 'targets run on the server only')
  } finally { globalThis.fetch = prev }
})

test('instance move: one command, clear errors for a missing --to or an unknown target', async () => {
  assert.equal((await capture(() => instanceCli(['move']))).code, 1)
  // File mode is gone: the moves to and from it are unknown targets.
  for (const to of ['files', 'hosted']) {
    const r = await capture(() => instanceCli(['move', '--to', to, '--json']))
    assert.equal(r.code, 1)
    assert.match(JSON.parse(r.out).error.hint, /--to postgres:\/\/… or --to s3/)
  }
  const unknown = await capture(() => instanceCli(['move', '--to', 'ftp://x', '--json']))
  assert.equal(unknown.code, 1)
  assert.equal(JSON.parse(unknown.out).error.code, 'bad_request')
  assert.equal((await capture(() => instanceCli(['move', '--help']))).code, 0)
})

// ------------------------------------------------------------------------------------------------ 0.30 (TES-313)

test('TES-313: one target order for every command: flags, then separe.config.*, then the environment', () => {
  const env = { SEPARE_URL: 'http://env.test', SEPARE_PROJECT_ID: 'penv', SEPARE_READ_TOKEN: 'read', SEPARE_TOKEN: 'write', CMS_TOKEN: 'cfg' }
  const cfg = { file: 'separe.config.ts', dir: '.', config: { projectId: 'pcfg', api: { url: 'http://cfg.test', tokenEnv: 'CMS_TOKEN' } } } as never
  const fromEnv = siteRemote({}, undefined, { env })!
  assert.deepEqual([fromEnv.url, fromEnv.project, fromEnv.token], ['http://env.test', 'penv', 'write'])
  assert.equal(siteRemote({}, undefined, { env, read: true })!.token, 'read', 'read-only commands try SEPARE_READ_TOKEN first')
  const fromCfg = siteRemote({}, cfg, { env, read: true })!
  assert.deepEqual([fromCfg.url, fromCfg.project, fromCfg.token], ['http://cfg.test', 'pcfg', 'cfg'], 'the config wins over the environment; api.tokenEnv replaces the token variables')
  const fromFlags = siteRemote({ url: 'http://flag.test/', project: 'pflag', token: 'tflag' }, cfg, { env })!
  assert.deepEqual([fromFlags.url, fromFlags.project, fromFlags.token], ['http://flag.test', 'pflag', 'tflag'])
  assert.equal(siteRemote({}, cfg, { env, local: true }), null, '--root: neither the config URL nor SEPARE_URL makes it remote')
  assert.equal(siteRemote({ url: 'http://flag.test' }, cfg, { env, local: true })!.url, 'http://flag.test')
  // Server commands (dataset, backup, migration, history, media) go remote only with --url and --project.
  assert.equal(serverRemote({}, { env }), null, 'SEPARE_URL never sends a maintenance command elsewhere')
  const srv = serverRemote({ url: 'http://flag.test', project: 'p' }, { env })!
  assert.deepEqual([srv.project, srv.token], ['p', 'write'])
  assert.equal(serverRemote({ url: 'http://flag.test' }, { env })!.project, undefined)
  assert.deepEqual(REMOTE_ENV, { url: 'SEPARE_URL', project: 'SEPARE_PROJECT_ID', token: 'SEPARE_TOKEN', readToken: 'SEPARE_READ_TOKEN' })
})

/** Capture process.stderr.write (schema writes its errors there) and console output while `fn` runs. */
async function captureAll(fn: () => Promise<number>): Promise<{ code: number; out: string }> {
  const lines: string[] = []
  const write = process.stderr.write.bind(process.stderr)
  process.stderr.write = ((s: string) => { lines.push(String(s)); return true }) as typeof process.stderr.write
  try { const r = await capture(fn); return { code: r.code, out: lines.join('') + r.out } } finally { process.stderr.write = write }
}

test('TES-313: schema and structure pull use the shared client: auth header, 401 and 403 with hints, the server\'s error envelope', async () => {
  const seen: (string | null)[] = []
  const recording = (async (url: string, init?: RequestInit) => { seen.push(new Headers(init?.headers).get('authorization')); return viaHttp(url, init) }) as typeof viaHttp
  const admin = await h.token(['admin'])
  const reader = await h.token(['content:read'])
  const out: string[] = []
  const schema = (args: string[]) => captureAll(() => schemaCli([...args, '--url', 'http://cms.test', '--project', h.pid], (s) => out.push(s), { fetch: recording }))
  const shown = await schema(['pull', '--format', 'json', '--out', join(h.dir, 'pulled-schema.json'), '--token', admin])
  assert.equal(shown.code, 0, shown.out)
  assert.equal(seen.at(-1), `Bearer ${admin}`)
  const anon = await schema(['pull', '--format', 'json', '--out', join(h.dir, 'anon.json')])
  assert.equal(anon.code, 1)
  assert.match(anon.out, /\n {2}\w+ · HTTP 401\n/)
  assert.match(flat(anon.out), /Next: Pass --token or SEPARE_TOKEN or SEPARE_READ_TOKEN, or run separe login/)

  const file = join(h.dir, 'structure.json')
  // TES-517: the Structure is pulled with the schema command (was `separe structure pull`).
  const pulled = await schema(['pull', '--format', 'structure', '--token', reader, '--out', file])
  assert.equal(pulled.code, 0, pulled.out)
  assert.match(flat(out.at(-1)!), /✓ Wrote the Structure .*structure\.json/)
  assert.ok(Array.isArray((JSON.parse(readFileSync(file, 'utf8')) as { items?: unknown[] }).items))
  assert.equal(seen.at(-1), `Bearer ${reader}`)
  const bad = await schema(['pull', '--format', 'structure', '--token', 'tsk_wrong'])
  assert.equal(bad.code, 1)
  assert.match(bad.out, /\n {2}\w+ · HTTP 401\n/)
  assert.match(bad.out, /Next: /)
  assert.equal((await schema(['pull', '--format', 'yaml', '--token', reader])).code, 1)
})

test('TES-313: the migration remote adapter uses the shared client; a read token cannot write or snapshot', async () => {
  const reader = await h.token(['content:read'])
  const adapter = remoteAdapter(serverRemote({ url: 'http://cms.test', project: h.pid, token: reader }, { fetch: viaHttp })!)
  assert.equal(adapter.projectId, h.pid)
  assert.ok(Array.isArray(await adapter.fetch('production', '*[_type == "note"]')))
  const write = await adapter.mutate('production', [{ createOrReplace: { _id: 'mig-denied', _type: 'note' } }] as never, { dryRun: false }).then(() => null, (e) => e)
  assert.ok(write instanceof CliError)
  assert.equal(write.status, 403)
  assert.deepEqual([write.status, write.code], [403, 'forbidden'], 'TES-811: status and code are fields, not a prefix of the message')
  const snap = await adapter.snapshot(['production'], 'denied').then(() => null, (e) => e)
  assert.equal(snap?.status, 403)
  assert.throws(() => remoteAdapter(serverRemote({ url: 'http://cms.test', token: reader })!), /remote mode needs --project/)
})

test('TES-531: migration run --url freezes the dataset from the snapshot to the last batch, and unfreezes on success and failure', async () => {
  const { runMigration } = await import('../src/dataops/migrate.ts')
  const admin = await h.token(['admin'])
  const other = await h.token(['content:read', 'content:write'])
  const seed = await h.call('POST', `/p/${h.pid}/v1/data/mutate/production`, { token: admin, body: { mutations: [1, 2, 3].map((n) => ({ createOrReplace: { _id: `mig-note-${n}`, _type: 'note', title: `Note ${n}` } })) } })
  assert.equal(seed.status, 200, seed.text)
  const frozenNow = () => h.app.admin.dataset(h.pid, 'production')!.frozen
  // While the batches run: another writer is refused, the run's own writes pass, the dataset names the migration.
  const seen: { other?: number; code?: string; label?: string; freezes: number } = { freezes: 0 }
  const watching = (async (url: string, init?: RequestInit) => {
    if (url.includes('/operation-freeze') && init?.method === 'POST') seen.freezes++
    if (url.includes('/data/mutate/') && seen.other === undefined) {
      const w = await h.call('POST', `/p/${h.pid}/v1/data/mutate/production`, { token: other, body: { mutations: [{ createOrReplace: { _id: 'mig-intruder', _type: 'note' } }] } })
      seen.other = w.status; seen.code = w.json?.error?.code; seen.label = frozenNow()?.operation?.label
    }
    return viaHttp(url, init)
  }) as typeof viaHttp
  const def = { title: 'Shout', migrate: { document: (d: any) => (String(d._id).startsWith('mig-note-') ? { ...d, title: String(d.title).toUpperCase() } : undefined) } }
  const sum = await runMigration(def as never, remoteAdapter(serverRemote({ url: 'http://cms.test', project: h.pid, token: admin }, { fetch: watching })!), { dataset: 'production' })
  assert.deepEqual(sum.errors, [])
  assert.equal(sum.changed, 3)
  assert.ok(sum.snapshot)
  assert.equal(seen.freezes, 1)
  assert.equal(seen.other, 409)
  assert.equal(seen.code, 'dataset_frozen')
  assert.equal(seen.label, 'migration "Shout"')
  assert.equal(frozenNow(), null, 'unfrozen after the run')
  assert.equal(h.app.admin.dataset(h.pid, 'production') && (await h.call('GET', `/p/${h.pid}/v1/data/doc/production/mig-note-1`, { token: admin })).json.documents[0].title, 'NOTE 1')
  // A dry run never freezes.
  seen.freezes = 0
  await runMigration(def as never, remoteAdapter(serverRemote({ url: 'http://cms.test', project: h.pid, token: admin }, { fetch: watching })!), { dataset: 'production', dryRun: true })
  assert.equal(seen.freezes, 0)
  // A batch the server refuses: the run stops with the error and the dataset is writable again.
  const bad = { title: 'Broken', migrate: { document: (d: any) => (String(d._id).startsWith('mig-note-') ? { type: 'createOrReplace', document: { _id: 'drafts.', _type: 'note' } } : undefined) } }
  const failed = await runMigration(bad as never, remoteAdapter(serverRemote({ url: 'http://cms.test', project: h.pid, token: admin }, { fetch: viaHttp })!), { dataset: 'production' })
  assert.ok(failed.errors.length, 'the server refused the batch')
  assert.equal(frozenNow(), null, 'unfrozen after a failed run')
  // Without admin the run cannot freeze (nor take the snapshot): refused before anything is written.
  const lower = { title: 'Whisper', migrate: { document: (d: any) => (String(d._id).startsWith('mig-note-') ? { ...d, title: String(d.title).toLowerCase() } : undefined) } }
  const writer = await runMigration(lower as never, remoteAdapter(serverRemote({ url: 'http://cms.test', project: h.pid, token: other }, { fetch: viaHttp })!), { dataset: 'production' }).then(() => null, (e) => e)
  assert.equal(writer?.status, 403)
  assert.equal(frozenNow(), null)
})

test('TES-531: an interrupted migration run --url ends its freeze before it exits', async () => {
  const admin = await h.token(['admin'])
  const codes: number[] = []
  const sigint = process.listenerCount('SIGINT')
  const adapter = remoteAdapter(serverRemote({ url: 'http://cms.test', project: h.pid, token: admin }, { fetch: viaHttp })!, { exit: (c) => { codes.push(c) } })
  let release!: () => void
  const run = adapter.exclusive!('production', 'migration "Slow"', async () => {
    assert.equal(h.app.admin.dataset(h.pid, 'production')!.frozen?.operation?.label, 'migration "Slow"')
    process.emit('SIGINT', 'SIGINT')
    await new Promise<void>((r) => { release = r; setTimeout(r, 2000) })
  })
  const { out } = await capture(async () => { while (!codes.length) await new Promise((r) => setTimeout(r, 10)); release(); await run; return 0 })
  assert.deepEqual(codes, [130])
  assert.match(out, /SIGINT: ending the freeze of production/)
  assert.equal(h.app.admin.dataset(h.pid, 'production')!.frozen, null)
  assert.equal(process.listenerCount('SIGINT'), sigint, 'the handler is removed after the run')
})

test('TES-531: an operation freeze is only the starting principal\'s: writes, renewals and the end; denials and expiry', async () => {
  const admin = await h.token(['admin'])
  const admin2 = await h.token(['admin'])
  const writer = await h.token(['content:read', 'content:write'])
  const base = `/v1/projects/${h.pid}/datasets/production/operation-freeze`
  assert.equal((await h.call('POST', base, { token: writer, body: { label: 'x' } })).status, 403, 'needs admin')
  assert.equal((await h.call('POST', base, { token: admin, body: { label: 'x', extra: 1 } })).json.error.code, 'bad_request')
  const start = await h.call('POST', base, { token: admin, body: { label: 'migration "Test"' } })
  assert.equal(start.status, 201, start.text)
  const id = start.json.operation.id
  assert.match(id, /^frz_/)
  try {
    assert.equal((await h.call('POST', base, { token: admin2, body: {} })).json.error.code, 'dataset_frozen', 'one freeze at a time')
    const write = (token: string, freeze?: string) => h.call('POST', `/p/${h.pid}/v1/data/mutate/production`, { token, headers: freeze ? { 'x-separe-freeze': freeze } : {}, body: { mutations: [{ createOrReplace: { _id: 'mig-held', _type: 'note' } }] } })
    assert.equal((await write(admin)).json.error.code, 'dataset_frozen', 'without the header the holder is refused too')
    assert.equal((await write(admin, id)).status, 200, 'the holder writes through it')
    assert.equal((await write(admin2, id)).json.error.code, 'freeze_lost', 'another principal cannot use the id')
    assert.equal((await write(admin, 'frz_guess')).json.error.code, 'freeze_lost')
    assert.equal((await h.call('PUT', `${base}/${id}`, { token: admin2 })).json.error.code, 'freeze_lost')
    const renewed = await h.call('PUT', `${base}/${id}`, { token: admin })
    assert.equal(renewed.status, 200, renewed.text)
    assert.ok(Date.parse(renewed.json.operation.expiresAt) > Date.now() + 9 * 60_000)
    assert.equal((await h.call('DELETE', `${base}/${id}`, { token: admin2 })).status, 403)
    assert.equal((await h.call('DELETE', `${base}/${id}`, { token: admin })).json.ended, true)
    assert.equal(h.app.admin.dataset(h.pid, 'production')!.frozen, null)
    assert.equal((await h.call('DELETE', `${base}/${id}`, { token: admin })).json.ended, false, 'ending twice is harmless')
    // A freeze its client stopped renewing ends by itself: writes through it and renewals get freeze_lost.
    const again = (await h.call('POST', base, { token: admin, body: {} })).json.operation.id
    const ds = h.app.admin.dataset(h.pid, 'production')!
    h.app.admin.setDatasetFrozen(ds.id, { ...ds.frozen!, operation: { ...ds.frozen!.operation!, expiresAt: new Date(Date.now() - 1000).toISOString() } }, again)
    assert.equal((await write(admin2)).status, 200, 'expired: writable for everyone')
    assert.equal((await h.call('PUT', `${base}/${again}`, { token: admin })).json.error.code, 'freeze_lost')
  } finally {
    h.app.admin.setDatasetFrozen(h.app.admin.dataset(h.pid, 'production')!.id, null)
  }
})

test('TES-313: the separe backup target uses the shared client: auth header, 404 as absent, TargetError with the status', async () => {
  const admin = await h.token(['admin'])
  const reader = await h.token(['content:read'])
  const auth: (string | null)[] = []
  const recording = (async (url: string, init?: RequestInit) => { auth.push(new Headers(init?.headers).get('authorization')); return viaHttp(url, init) }) as typeof viaHttp
  const t = new SepareTarget({ url: 'http://cms.test/', projectId: h.pid }, admin, { fetch: recording })
  await t.put('tes313/a.txt', new TextEncoder().encode('hello'), { contentType: 'text/plain' })
  assert.equal(new TextDecoder().decode((await t.get('tes313/a.txt'))!), 'hello')
  assert.equal(await t.exists('tes313/a.txt'), true)
  assert.ok((await t.list('tes313/')).some((i) => i.key.endsWith('a.txt')))
  assert.equal(await t.get('tes313/missing.txt'), null, '404 means absent')
  await t.delete('tes313/a.txt')
  assert.equal(await t.exists('tes313/a.txt'), false)
  assert.ok(auth.length > 0 && auth.every((a) => a === `Bearer ${admin}`))
  const weak = new SepareTarget({ url: 'http://cms.test', projectId: h.pid }, reader, { fetch: viaHttp })
  const e = await weak.list('').then(() => null, (x) => x)
  assert.ok(e instanceof TargetError)
  assert.equal(e.status, 502)
  assert.equal(e.code, 'target_error')
  assert.match(e.message, new RegExp(`^separe: GET /v1/projects/${h.pid}/backup/store failed: 403 forbidden: `))
  assert.deepEqual(e.details, { status: 403 })
  assert.equal((await weak.test()).ok, false)
})

test('TES-703: separe-server api without --url loads the plugins, so a plugin route answers in-process', () => {
  const dir = mkdtempSync(join(tmpdir(), 'separe-cli-plugins-'))
  const env = { ...process.env, SEPARE_DATA_DIR: dir, SEPARE_DATABASE_URL: '', SEPARE_CONFIG: '' }
  const cli = (...args: string[]) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(import.meta.dirname, '../src/cli.ts'), ...args], { encoding: 'utf8', env, timeout: 120_000 })
  try {
    assert.equal(cli('users', 'create', '--email', 'admin@example.test', '--password', 'a-long-test-password', '--admin').status, 0)
    assert.equal(cli('project', 'create', 'Plugins').status, 0)
    const answer = cli('api', 'GET', '/plugins/seo/:pid/llms/config')
    assert.equal(answer.status, 0, answer.stderr + answer.stdout)
    assert.equal(JSON.parse(answer.stdout).defaultLanguage, 'en')
    const unknown = cli('api', 'GET', '/plugins/nope/:pid/anything')
    assert.equal(unknown.status, 1)
    assert.match(unknown.stderr + unknown.stdout, /not_found · HTTP 404/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('2026-12-02: separe api with a relative data/… path answers 404 with the absolute /p/{project}/v1/ form; that form works', async () => {
  const { apiCli } = await import('../sdk/cli/api.ts')
  const run = async (path: string) => {
    const out: string[] = [], err: string[] = []
    const code = await apiCli(['GET', path, '--project', h.pid], (l) => { out.push(l) }, { app: h.app, cwd: h.dir, error: (l) => { err.push(l) } })
    return { code, out: out.join('\n'), err: err.join('\n') }
  }
  const wrong = await run('data/history/production/documents/card-1')
  assert.equal(wrong.code, 1)
  assert.match(wrong.err, /not_found · HTTP 404/)
  assert.match(flat(wrong.err), /Next: Content routes are under \/p\/<project>\/v1\/.*separe api GET \/p\/\{project\}\/v1\/data\/history\/production\/documents\/card-1/)
  const right = await run('/p/{project}/v1/data/history/production/documents/card-1')
  assert.equal(right.code, 0, right.err)
  assert.ok(Array.isArray(JSON.parse(right.out).revisions))
  assert.ok(!(await run('nope')).err.includes('Content routes'), 'other relative paths keep the plain 404')
})
