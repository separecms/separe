// TES-507: values that the two database engines treat differently must not change what the API answers. Runs on the
// engine of the run (npm test: SQLite; npm run test:pg: Postgres).
//  - U+0000 in text: SQLite stores it (and node:sqlite reads the text up to it), Postgres refuses it. Before 0.63 a document with such a title could not be
//    deleted on Postgres (the Trash stores the title), and searches for it answered 500.
//  - LIKE wildcards and the escape character in searches are literal on both.
//  - Characters outside the BMP and long values round-trip.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { ENGINE } from './engines.ts'

const h = await securityHarness()
after(() => h.cleanup())
const NUL = 'a\u0000b'
const mutate = (mutations: unknown[]) => h.call('POST', `/p/${h.pid}/v1/data/mutate/production`, { body: { mutations } })
const trash = async (q: string) => (await h.call('GET', `/p/${h.pid}/v1/trash/production?q=${encodeURIComponent(q)}`))

test('a NUL character in titles, labels and searches never fails a request', async () => {
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } })).status, 200)
  assert.equal((await mutate([{ create: { _id: 'nul-1', _type: 'post', title: NUL } }])).status, 200)
  // The document keeps the character (it is JSON); the Trash row, the activity event and the search must cope.
  assert.equal((await h.call('GET', `/p/${h.pid}/v1/data/doc/production/nul-1`)).json.documents[0].title, NUL)
  assert.equal((await mutate([{ delete: { id: 'nul-1' } }])).status, 200, 'the delete writes the title to the Trash')
  const list = await h.call('GET', `/p/${h.pid}/v1/trash/production`)
  assert.equal(list.status, 200)
  assert.equal(list.json.total, 1)
  // What comes back differs (Postgres drops the character, node:sqlite cuts the text at it); neither fails.
  assert.match(String(list.json.items[0].title), /^a/)
  assert.equal((await trash(NUL)).status, 200)
  assert.equal((await h.call('GET', `/v1/projects/${h.pid}/activity?q=${encodeURIComponent(NUL)}`)).status, 200)
  assert.equal((await h.call('GET', `/v1/instance/users?q=${encodeURIComponent(NUL)}`)).status, 200)
  // TES-509: names, labels, ids and emails refuse it on both engines (400, never a 500 or a stripped duplicate).
  const token = await h.call('POST', `/v1/projects/${h.pid}/tokens`, { body: { currentPassword: 'owner-password-1', label: `label ${NUL}`, permissions: ['content:read'] } })
  assert.equal(token.status, 400)
  assert.equal(token.json.error.code, 'invalid_text')
  const renamed = await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { name: `Probe ${NUL}` } })
  assert.equal(renamed.json.error.code, 'invalid_text')
  assert.doesNotMatch(h.app.admin.project(h.pid)!.name, /^Probe/)
})

test('TES-509: an email or a name with U+0000 is refused: no second user, no 500, no duplicate invitation', async () => {
  const owner = { email: 'owner@sec.test' }
  const twin = 'owner\u0000@sec.test'
  const created = await h.call('POST', '/v1/instance/users', { body: { email: twin, password: 'another-password-1' } })
  assert.equal(created.status, 400, created.text)
  assert.equal(h.app.admin.listUsers().filter((u) => u.email.toLowerCase() === owner.email.toLowerCase()).length, 1)
  const m = h.app.admin.createUser({ email: 'nul-m1@sec.test', name: 'm1', status: 'active' })
  const patched = await h.call('PATCH', `/v1/instance/users/${m.id}`, { body: { email: twin } })
  assert.equal(patched.status, 400, patched.text)
  assert.equal(h.app.admin.userById(m.id)!.email, 'nul-m1@sec.test')
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/members`, { body: { email: 'nul-new@sec.test', role: 'editor' } })).status < 300, true)
  const again = await h.call('POST', `/v1/projects/${h.pid}/members`, { body: { email: 'nul-new\u0000@sec.test', role: 'editor' } })
  assert.equal(again.status, 400, again.text)
  // The validators refuse it too (paths that do not come through a request body: the CLI, MCP tools, settings files).
  const { EMAIL } = await import('../src/lib/names.ts')
  const { isEmail } = await import('../src/email/mailer.ts')
  for (const bad of [twin, 'a\u0001b@x.test', 'ab@x\u007f.test']) { assert.equal(EMAIL.test(bad), false, JSON.stringify(bad)); assert.equal(isEmail(bad), false, JSON.stringify(bad)) }
  assert.equal(isEmail('ab@x.test') && EMAIL.test('ab@x.test'), true)
  // A key with it is refused on the content API too; a document's text keeps it there (stored as JSON).
  const key = await h.call('POST', `/p/${h.pid}/v1/data/mutate/production`, { body: { mutations: [{ create: { _id: 'nul-key', _type: 'post', ['ti\u0000tle']: 'x' } }] } })
  assert.equal(key.json.error?.code, 'invalid_text')
})

test('LIKE wildcards and the escape character in a search are literal; astral characters and long values round-trip', async () => {
  const title = 'emoji 😀 𝒳 100%_done\\x'
  assert.equal((await mutate([{ create: { _id: 'w-1', _type: 'post', title } }, { create: { _id: 'w-2', _type: 'post', title: 'plain 100 done' } }])).status, 200)
  assert.equal((await mutate([{ delete: { id: 'w-1' } }, { delete: { id: 'w-2' } }])).status, 200)
  const found = async (q: string) => ((await trash(q)).json.items as { id: string }[]).map((i) => i.id).sort()
  assert.deepEqual(await found('100%'), ['w-1'], '% is not a wildcard')
  assert.deepEqual(await found('%_done'), ['w-1'], '_ is not a wildcard')
  assert.deepEqual(await found('\\x'), ['w-1'], 'the escape character is literal')
  assert.deepEqual(await found('😀 𝒳'), ['w-1'])
  assert.deepEqual(await found('DONE'), ['w-1', 'w-2'], 'ASCII letters match in any case on both engines')
  assert.equal((await trash('😀')).json.items[0].title, title)
  const long = 'x'.repeat(300_000)
  assert.equal((await mutate([{ create: { _id: 'long-1', _type: 'post', title: long } }])).status, 200)
  assert.equal((await h.call('GET', `/p/${h.pid}/v1/data/doc/production/long-1`)).json.documents[0].title.length, long.length)
  assert.equal((await mutate([{ delete: { id: 'long-1' } }])).status, 200)
})

test('a known difference: case-insensitive search of non-ASCII letters (Postgres: yes, SQLite: ASCII only)', async () => {
  assert.equal((await mutate([{ create: { _id: 'c-1', _type: 'post', title: 'Čaj o piatej' } }])).status, 200)
  assert.equal((await mutate([{ delete: { id: 'c-1' } }])).status, 200)
  assert.equal((await trash('Čaj')).json.total, 1)
  // docs/self-hosting/storage.md#differences-between-the-engines
  assert.equal((await trash('čaj')).json.total, ENGINE === 'postgres' ? 1 : 0)
})
