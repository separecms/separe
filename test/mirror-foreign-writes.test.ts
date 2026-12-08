// 2026-12-02: the document mirror follows writes by other processes (src/store/document-changes.ts). A server process
// answered from its in-memory mirror after another process (the CLI in local mode) had changed the documents, and an
// edit made a draft from the stale copy. Runs on SQLite (`npm test`) and Postgres (`npm run test:pg`): this process is
// the server (an App with the dataset loaded), a second process (test/fixtures/content-peer.ts, and the real CLI for
// `backup restore`) writes to the same database.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { DatabaseSync, StatementSync } from 'node:sqlite'
import { securityHarness } from './security-helpers.ts'
import { PgDatabase } from '../src/store/postgres/db.ts'
import { dataops } from '../src/dataops/service.ts'

const ROOT = join(import.meta.dirname, '..')
const h = await securityHarness()
const db = h.app.admin.db as any
const pg: PgDatabase | null = db.dialect === 'postgres' ? db : null
const children: ReturnType<typeof spawn>[] = []
after(() => { for (const c of children) c.kill(); h.cleanup() })

const P = `/p/${h.pid}/v1`
const schema = { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'subtitle', type: 'string' }] }] }
assert.equal((await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: schema })).status, 200)
const write = await h.token(['content:read', 'content:write', 'content:publish'])
const read = await h.token(['content:read'])
const ds = h.app.admin.dataset(h.pid, 'production')!

const mutate = async (mutations: unknown[]) => {
  const r = await h.call('POST', `${P}/data/mutate/production`, { token: write, body: { mutations } })
  assert.equal(r.status, 200, r.text)
  return r
}
await mutate(['one', 'two', 'three', 'settings'].map((id) => ({ create: { _id: id, _type: 'post', title: id === 'settings' ? 'Original' : id } })))
const snapshot = await dataops(h.app).snapshots.create(h.pid)

const titles = async () => {
  const r = await h.call('GET', `${P}/data/query/production?query=${encodeURIComponent('*[_type == "post"] | order(_id asc) { _id, title }')}`, { token: read })
  assert.equal(r.status, 200, r.text)
  return { etag: r.headers.get('etag'), docs: Object.fromEntries((r.json.result as { _id: string; title: string }[]).map((d) => [d._id, d.title])) }
}
const doc = async (id: string) => (await h.call('GET', `${P}/data/doc/production/${id}`, { token: read })).json.documents?.[0] ?? null

/** Postgres hears another process through NOTIFY (a few ms); SQLite sees it on the next event-loop turn. */
async function eventually(check: () => Promise<boolean>, ms = 5000) {
  const end = Date.now() + ms
  while (Date.now() < end) { if (await check()) return true; await new Promise((r) => setTimeout(r, 20)) }
  return check()
}

/** The second process: its own App on the same data directory (database, schema). */
async function peer() {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'test/fixtures/content-peer.ts'), h.dir], { stdio: ['pipe', 'pipe', 'inherit'], env: process.env })
  children.push(child)
  const lines = createInterface({ input: child.stdout! })[Symbol.asyncIterator]()
  assert.deepEqual(JSON.parse((await lines.next()).value as string), { ready: true })
  return async (method: string, path: string, body?: unknown) => {
    child.stdin!.write(JSON.stringify({ method, path, token: write, body }) + '\n')
    const r = JSON.parse((await lines.next()).value as string) as { status: number; text: string }
    return { status: r.status, json: JSON.parse(r.text) }
  }
}

/** The server CLI in local mode on the same data directory (no --url), as `docker compose exec separe separe-server …` runs it. */
function cli(...args: string[]) {
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'src/cli.ts'), ...args], { encoding: 'utf8', env: { ...process.env, SEPARE_DATA_DIR: h.dir }, timeout: 120_000 })
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` }
}

test('another process patches, creates and deletes: the server answers queries and gets with the new state, with a new ETag, generation and content version', async () => {
  const before = await titles() // the dataset is loaded in this process
  assert.deepEqual(before.docs, { one: 'one', settings: 'Original', three: 'three', two: 'two' })
  const gen = h.app.store.generation(ds), version = h.app.admin.contentVersion(ds.id)
  const call = await peer()
  const r = await call('POST', `${P}/data/mutate/production`, { mutations: [
    { patch: { id: 'one', set: { title: 'one (peer)' } } },
    { create: { _id: 'four', _type: 'post', title: 'four' } },
    { delete: { id: 'three' } },
  ] })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.ok(await eventually(async () => (await titles()).docs.one === 'one (peer)'), 'the query sees the other process\'s patch')
  const now = await titles()
  assert.deepEqual(now.docs, { four: 'four', one: 'one (peer)', settings: 'Original', two: 'two' })
  assert.notEqual(now.etag, before.etag)
  assert.equal((await doc('one'))?.title, 'one (peer)')
  assert.equal((await doc('four'))?.title, 'four')
  assert.equal(await doc('three'), null)
  assert.notEqual(h.app.store.generation(ds), gen)
  // The public content version (ETags of routes, feeds, sitemaps) follows too; on Postgres a write-behind statement
  // of the other process moves it a moment after its commit.
  assert.ok(await eventually(async () => h.app.admin.contentVersion(ds.id) > version), 'the content version moved')
})

test('2026-12-02 incident: after a local `backup restore` next to the server, the next edit starts from the restored version and a publish keeps it', async () => {
  // The server changes the document; the CLI restores the snapshot's version of it, as in the incident.
  await mutate([{ patch: { id: 'settings', set: { title: 'Changed' } } }])
  assert.equal((await titles()).docs.settings, 'Changed')
  const restored = cli('backup', 'restore', snapshot.id, '--project', h.pid, '--ids', 'settings', '--yes')
  assert.equal(restored.status, 0, restored.out)
  assert.ok(await eventually(async () => (await titles()).docs.settings === 'Original'), 'the query serves the restored version')
  assert.equal((await doc('settings'))?.title, 'Original')
  // The edit makes its draft from the published version the server holds now.
  const edit = await h.call('POST', `${P}/data/actions/production`, { token: write, body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'settings', patch: { set: { subtitle: 'edited' } } }] } })
  assert.equal(edit.status, 200, edit.text)
  const draft = await doc('drafts.settings')
  assert.equal(draft?.title, 'Original', 'the draft is built from the restored version, not the stale one')
  assert.equal(draft?.subtitle, 'edited')
  const pub = await h.call('POST', `${P}/data/actions/production`, { token: write, body: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'settings' }] } })
  assert.equal(pub.status, 200, pub.text)
  assert.equal((await doc('settings'))?.title, 'Original')
})

test('a write built from a version another process replaced is refused with revision_mismatch, and the retry starts from the new version', async () => {
  await titles() // loaded
  // Another connection changes `two` without a transaction row: the change feed does not see it, so the mirror is
  // stale when the write is prepared, exactly as when the other commit lands between this server's read and its write.
  const row = (raw: { get(sql: string, ...p: unknown[]): any; run(sql: string, ...p: unknown[]): void }) => {
    const cur = raw.get('SELECT doc FROM documents WHERE dataset_id = ? AND id = ?', ds.id, 'two')
    const next = { ...JSON.parse(cur.doc), title: 'two (elsewhere)', _rev: 'elsewhere' }
    raw.run('UPDATE documents SET rev = ?, doc = ? WHERE dataset_id = ? AND id = ?', 'elsewhere', JSON.stringify(next), ds.id, 'two')
  }
  if (pg) {
    const o = new PgDatabase(pg.url, { schema: pg.schema })
    try { row({ get: (sql, ...p) => o.prepare(sql).get(...p), run: (sql, ...p) => { o.prepare(sql).run(...p) } }) } finally { o.close() }
  } else {
    const o = new DatabaseSync(join(h.dir, 'separe.db'))
    try { row({ get: (sql, ...p) => o.prepare(sql).get(...(p as any[])), run: (sql, ...p) => { o.prepare(sql).run(...(p as any[])) } }) } finally { o.close() }
  }
  assert.equal((await titles()).docs.two, 'two', 'the mirror still holds the old version')
  const edit = () => h.call('POST', `${P}/data/actions/production`, { token: write, body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'two', patch: { set: { subtitle: 'mine' } } }] } })
  const refused = await edit()
  assert.equal(refused.status, 409, refused.text)
  assert.equal(refused.json.error?.code ?? refused.json.code, 'revision_mismatch', refused.text)
  assert.equal(await doc('drafts.two'), null, 'nothing was written')
  // The refusal reloaded the dataset: the retry builds the draft from the other process's version.
  assert.equal((await titles()).docs.two, 'two (elsewhere)')
  const retry = await edit()
  assert.equal(retry.status, 200, retry.text)
  assert.equal((await doc('drafts.two'))?.title, 'two (elsewhere)')
})

test('this process\'s own writes never reload its mirror (SQLite: its own transaction rows; Postgres: its own connection\'s NOTIFY)', async () => {
  await titles()
  const mirror = h.app.store.load(ds)
  for (let i = 0; i < 3; i++) await mutate([{ patch: { id: 'one', set: { subtitle: `own ${i}` } } }])
  await new Promise((r) => setTimeout(r, 300)) // Postgres: the notifications of these commits arrive and are ignored
  assert.equal((await doc('one'))?.subtitle, 'own 2')
  assert.equal(h.app.store.load(ds), mirror, 'the same mirror, not a reload')
})

test('the normal path: a repeated read runs no SQL (SQLite: only PRAGMA data_version, once per event-loop turn; Postgres: no round trip)', async () => {
  const path = `${P}/data/query/production?query=${encodeURIComponent('*[_type == "post"]{title}')}`
  for (let i = 0; i < 2; i++) assert.equal((await h.call('GET', path, { token: read })).status, 200)
  if (pg) {
    const before = pg.stats.roundTrips
    assert.equal((await h.call('GET', path, { token: read })).status, 200)
    assert.equal((await h.call('GET', `${P}/data/doc/production/one`, { token: read })).status, 200)
    assert.equal(pg.stats.roundTrips - before, 0)
    return
  }
  const S = StatementSync.prototype as any
  const orig: Record<string, any> = {}
  const seen = { dataVersion: 0, other: [] as string[] }
  for (const m of ['get', 'all', 'run', 'iterate']) {
    orig[m] = S[m]
    S[m] = function (...a: unknown[]) { if (this.sourceSQL === 'PRAGMA data_version') seen.dataVersion++; else seen.other.push(this.sourceSQL); return orig[m].apply(this, a) }
  }
  try {
    assert.equal((await h.call('GET', path, { token: read })).status, 200)
    assert.equal((await h.call('GET', `${P}/data/doc/production/one`, { token: read })).status, 200)
  } finally { for (const m of Object.keys(orig)) S[m] = orig[m] }
  assert.deepEqual(seen.other, [])
  // The read cache and the mirror each read data_version once per event-loop turn a request passes through.
  assert.ok(seen.dataVersion <= 12, `${seen.dataVersion} data_version reads for two requests`)
})
