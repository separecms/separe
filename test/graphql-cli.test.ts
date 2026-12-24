// TES-756: `separe graphql schema`, on this machine's data and over HTTP.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import '../src/cli/local-server.ts' // the server CLI's local mode
import { graphqlCli } from '../sdk/cli/graphql.ts'
import { securityHarness } from './security-helpers.ts'

const h = await securityHarness()
const cwd = mkdtempSync(join(tmpdir(), 'separe-graphql-cli-'))
after(() => { h.cleanup(); rmSync(cwd, { recursive: true, force: true }) })
const post = { name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string', title: 'Title' }] }
const lead = { name: 'lead', type: 'document', title: 'Lead', visibility: 'private', fields: [{ name: 'email', type: 'string', title: 'Email' }] }
const deploy = async (types: unknown[]) => { const r = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types }, force: true } }); assert.equal(r.status, 200, r.text) }
await deploy([post, lead])
assert.equal((await h.call('PATCH', '/v1/instance/modules', { body: { modules: { graphql: true } } })).status, 200)

/** Over HTTP to the test server, with a token. */
const fetcher = (url: string, init?: RequestInit) => Promise.resolve(h.http.request(url, init))
const run = async (argv: string[], deps = {}) => {
  const out: string[] = [], err: string[] = []
  const code = await graphqlCli(argv, (l) => out.push(l), { cwd, error: (l) => err.push(l), ...deps })
  return { code, out: out.join('\n'), err: err.join('\n') }
}
const remote = (token: string) => ['--url', 'http://cms.test', '--project', h.pid, '--token', token]

test('the schema as text, to standard output or a file, from this machine or a server', async () => {
  const local = await run(['schema', '--project', h.pid], { app: h.app })
  assert.equal(local.code, 0, local.err)
  assert.match(local.out, /^type Post implements SepareDocument/m)
  assert.match(local.out, /^type Lead /m, 'the instance admin reads private types')

  const over = await run(['schema', ...remote(await h.token(['content:read']))], { fetch: fetcher })
  assert.equal(over.code, 0, over.err)
  assert.match(over.out, /^type Post /m)

  const file = join(cwd, 'schema.graphql')
  const written = await run(['schema', '--out', file, '--project', h.pid], { app: h.app })
  assert.deepEqual([written.code, written.out], [0, ''], written.err)
  assert.equal(readFileSync(file, 'utf8'), `${local.out}\n`)
  assert.match(written.err, /Wrote /)

  const json = JSON.parse((await run(['schema', '--json', '--project', h.pid], { app: h.app })).out)
  assert.deepEqual([json.file, json.dataset, json.warnings], [null, 'production', []])
  assert.match(json.sdl, /type Post /)
})

test('what is left out is a note, never part of the schema', async () => {
  await deploy([post, lead, { name: 'query', type: 'document', title: 'Query', fields: [{ name: 'title', type: 'string', title: 'Title' }] }])
  const r = await run(['schema', '--project', h.pid], { app: h.app })
  assert.equal(r.code, 0, r.err)
  assert.match(r.err, /Left out: The type "/)
  assert.ok(!r.out.includes('Left out'))
  await deploy([post, lead])
})

test('refusals: no right to the schema, the module off, a wrong subcommand', async () => {
  const denied = await run(['schema', ...remote(await h.token(['content:create'], { types: { write: ['lead'] } }))], { fetch: fetcher })
  assert.deepEqual([denied.code, denied.out], [1, ''])
  assert.ok(!/Lead|lead/.test(denied.err), denied.err)
  assert.equal((await h.call('PATCH', '/v1/instance/modules', { body: { modules: { graphql: false } } })).status, 200)
  const off = await run(['schema', ...remote(await h.token(['content:read']))], { fetch: fetcher })
  assert.equal(off.code, 1)
  assert.match(off.err, /GraphQL/)
  const wrong = await run(['pull'])
  assert.equal(wrong.code, 1)
  assert.match(wrong.err, /separe graphql schema/)
})
