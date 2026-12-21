// TES-698: `separe-server project create | list`: local (in-process as the instance admin) and remote (--url --token),
// with the refusals a project token and a wrong call get. The client CLI (separe) does not run them.
import '../src/cli/local-server.ts' // the local mode of the command (the server CLI imports it)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { projectServerCli } from '../src/cli/project.ts'
import { CLI_COMMANDS } from '../sdk/cli/commands.ts'
import { inProcess } from './cli-helpers.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const viaHttp = (url: string, init?: RequestInit) => Promise.resolve(h.http.request(url, init))

async function run(args: string[], deps: Parameters<typeof projectServerCli>[2] = { app: h.app }) {
  const lines: string[] = []
  const r = await inProcess(() => projectServerCli(args, (l) => { lines.push(l) }, deps))
  return { code: r.code, out: lines.join('\n'), err: r.err }
}

test('project create (local): a new project with its dataset, the id and the next steps', async () => {
  const r = await run(['create', 'Acme website', '--dataset', 'live'])
  assert.equal(r.code, 0, r.err)
  const id = /\(([a-z0-9]+)\) with the dataset live/.exec(r.out)?.[1]
  assert.ok(id, r.out)
  assert.equal(h.app.admin.project(id)?.name, 'Acme website')
  assert.match(r.out, new RegExp(`separe-server tokens create --project ${id}`))
  assert.match(r.out, /separe schema deploy/)
  const j = await run(['create', 'Second', '--json'])
  assert.equal(j.code, 0, j.err)
  const parsed = JSON.parse(j.out)
  assert.equal(parsed.project.name, 'Second')
  assert.ok(parsed.next.length >= 2)
  // list shows both
  const l = await run(['list'])
  assert.equal(l.code, 0, l.err)
  assert.match(l.out, /Acme website/)
  assert.match(l.out, /Second/)
  assert.ok(JSON.parse((await run(['list', '--json'])).out).projects.some((p: { id: string }) => p.id === id))
})

test('project list --deleted: the projects in the trash, locally and with an organization token (TES-925)', async () => {
  assert.match((await run(['list', '--deleted'])).out, /No deleted projects/)
  const p = h.app.admin.createProject({ name: 'Gone' })
  h.app.admin.trashProject(p.id, null, new Date().toISOString())
  const l = await run(['list', '--deleted'])
  assert.equal(l.code, 0, l.err)
  assert.match(l.out, new RegExp(`${p.id} +Gone`))
  assert.doesNotMatch((await run(['list'])).out, /Gone/)
  const { secret } = (await h.call('POST', `/v1/organizations/${p.organizationId}/tokens`, { body: { label: 'cli', role: 'administrator', currentPassword: 'owner-password-1' } })).json
  const remote = await run(['list', '--deleted', '--json', '--url', 'http://cms.test', '--token', secret], { fetch: viaHttp as typeof fetch })
  assert.equal(remote.code, 0, remote.err)
  assert.deepEqual(JSON.parse(remote.out).projects.map((x: { id: string }) => x.id), [p.id])
})

test('project create: input errors and wrong calls exit 1 with a hint', async () => {
  const none = await run(['create'])
  assert.equal(none.code, 1)
  assert.match(none.err, /needs the project's name/)
  const bad = await run(['create', 'X', '--dataset', 'Bad Name!'])
  assert.equal(bad.code, 1)
  assert.match(bad.err, /dataset/i)
  assert.equal((await run(['rename', 'x'])).code, 1)
  assert.equal((await run(['list', '--archived', 'nope'])).code, 1)
  assert.equal((await run(['--help'])).code, 0)
})

test('project create (remote): an organization token creates; a project token is refused', async () => {
  const orgs = await h.call('GET', '/v1/organizations')
  const oid = orgs.json.organizations[0].organization?.id ?? orgs.json.organizations[0].id
  const t = await h.call('POST', `/v1/organizations/${oid}/tokens`, { body: { label: 'cli', role: 'developer' } })
  assert.equal(t.status, 201, t.text)
  const r = await run(['create', 'Remote site', '--url', 'http://cms.test', '--token', t.json.secret], { fetch: viaHttp })
  assert.equal(r.code, 0, r.err)
  assert.match(r.out, /Created project Remote site/)
  assert.match(r.out, /POST \/v1\/projects\/[a-z0-9]+\/tokens/)
  const projectToken = await h.token(['content:read', 'schema:write'])
  const refused = await run(['create', 'Nope', '--url', 'http://cms.test', '--token', projectToken], { fetch: viaHttp })
  assert.equal(refused.code, 1)
  assert.match(refused.err, /Project tokens cannot create projects/)
})

test('project create and list are server commands (a project\'s settings: separe pull settings and separe deploy)', () => {
  const c = CLI_COMMANDS.find((x) => x.name === 'project')!
  assert.deepEqual(c.subcommands, ['create', 'list'])
  assert.equal(c.client, undefined)
})
