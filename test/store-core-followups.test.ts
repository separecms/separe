// TES-469 / TES-470 (0.55 review follow-ups): LIKE searches on the shared escaping, multi-statement writes that are
// all-or-nothing, the bounded S3 "known blobs" set, and the core fixes (agent attributes, snapshot targets, form
// intake, Help pages, the query depth hint).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openDatabase } from '../src/store/sqlite/db.ts'
import { AdminStore } from '../src/store/sqlite/admin-store.ts'
import { SqliteContentStore } from '../src/store/sqlite/content-store.ts'
import { DataOpsStore } from '../src/dataops/store.ts'
import { ConversationStore } from '../src/ai/assistant/store.ts'
import { listAiCalls } from '../src/ai/log.ts'
import { S3BlobStorage } from '../src/media/s3-blobs.ts'
import { mergeAttributes } from '../src/agent/actions.ts'
import { securityHarness } from './security-helpers.ts'
import type { App } from '../src/server/context.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SQLITE_ONLY as sqliteOnly } from './engines.ts'

const SQLITE_ONLY = sqliteOnly('in-memory database and SQLite triggers')

function fresh() {
  const db = openDatabase(':memory:')
  const admin = new AdminStore(db)
  const p = admin.createProject({ name: 'P', datasets: [{ name: 'production', visibility: 'public' }] })
  return { db, admin, pid: p.id, ds: admin.dataset(p.id, 'production')! }
}
/** Make every statement of `sql` on `table` fail, as a crash or a lost connection part-way would. */
const failOn = (db: ReturnType<typeof openDatabase>, table: string, op: 'INSERT' | 'UPDATE' | 'DELETE') =>
  db.exec(`CREATE TRIGGER fail_${table}_${op.toLowerCase()} BEFORE ${op} ON ${table} BEGIN SELECT RAISE(ABORT, 'injected failure'); END`)

// ------------------------------------------------------------------------------------------------ LIKE (TES-469)
test('assistant conversation search treats % and _ literally (they used to be stripped)', { skip: SQLITE_ONLY }, () => {
  const { db, admin, pid } = fresh()
  const store = new ConversationStore(db)
  const user = admin.createUser({ email: 'u1@x.test', name: 'U1', passwordHash: 'x' }) // TES-551: threads belong to a person (foreign key)
  for (const title of ['Fix get_document', 'Fix getXdocument', '100% done', '100 done']) store.create({ projectId: pid, userId: user.id, dataset: 'production', title })
  const q = (s: string) => store.list({ projectId: pid, q: s }, { page: 1, pageSize: 10, offset: 0, sort: 'updated', order: 'desc' }).conversations.map((c) => c.title).sort()
  assert.deepEqual(q('get_document'), ['Fix get_document'])
  assert.deepEqual(q('100%'), ['100% done'])
  assert.deepEqual(q('GET_'), ['Fix get_document'], 'case-insensitive')
})

test('AI log user filter matches the label literally', { skip: SQLITE_ONLY }, () => {
  const { db, admin, pid } = fresh()
  const ins = db.prepare('INSERT INTO ai_calls (id, ts, project_id, principal_kind, principal_label, feature, status) VALUES (?, ?, ?, ?, ?, ?, ?)')
  ins.run('c1', '2026-01-01T00:00:01Z', pid, 'token', 'build_bot', 'action', 'ok')
  ins.run('c2', '2026-01-01T00:00:02Z', pid, 'token', 'buildXbot', 'action', 'ok')
  ins.run('c3', '2026-01-01T00:00:03Z', pid, 'token', '100% agent', 'action', 'ok')
  const app = { admin } as unknown as App
  const ids = (user: string) => listAiCalls(app, { projectId: pid, user }, { page: 1, pageSize: 10 }).calls.map((c) => c.id).sort()
  assert.deepEqual(ids('build_bot'), ['c1'])
  assert.deepEqual(ids('100%'), ['c3'])
  assert.deepEqual(ids('%'), ['c3'])
})

// ------------------------------------------------------------------------------------------------ transactions (TES-469)
test('deleting a backup target removes its snapshots and schedules, or nothing when a statement fails', { skip: SQLITE_ONLY }, () => {
  const { db, pid } = fresh()
  const store = new DataOpsStore(db)
  const t = store.createTarget({ projectId: pid, name: 'disk', kind: 'local', config: {}, secrets: {}, encrypt: false })
  db.prepare("INSERT INTO snapshots (project_id, target_id, id, kind, created_at, summary) VALUES (?, ?, 's1', 'full', '2026-01-01', '{}')").run(pid, t.id)
  db.prepare("INSERT INTO backup_schedules (id, project_id, name, target_id, cron, created_at, updated_at) VALUES ('sch1', ?, 'nightly', ?, '0 3 * * *', '2026-01-01', '2026-01-01')").run(pid, t.id)
  const count = (table: string) => Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE project_id = ?`).get(pid) as { n: number }).n)
  failOn(db, 'backup_schedules', 'DELETE')
  assert.throws(() => store.deleteTarget(pid, t.id), /injected failure/)
  assert.deepEqual([count('backup_targets'), count('snapshots'), count('backup_schedules')], [1, 1, 1], 'all or nothing')
  db.exec('DROP TRIGGER fail_backup_schedules_delete')
  store.deleteTarget(pid, t.id)
  assert.deepEqual([count('backup_targets'), count('snapshots'), count('backup_schedules')], [0, 0, 0])
})

test('dropping a dataset removes its revisions and Trash rows, or nothing when a statement fails', { skip: SQLITE_ONLY }, () => {
  const { db, ds } = fresh()
  const store = new SqliteContentStore(db)
  db.prepare("INSERT INTO revisions (dataset_id, document_id, rev, transaction_id, author, kind, snapshot, created_at) VALUES (?, 'a', 'r1', 't1', 'u', 'edit', '{}', '2026-01-01')").run(ds.id)
  db.prepare("INSERT INTO trash (dataset_id, document_id, type, transaction_id, deleted_by, deleted_at) VALUES (?, 'b', 'post', 't2', 'u', '2026-01-01')").run(ds.id)
  const count = (table: string) => Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE dataset_id = ?`).get(ds.id) as { n: number }).n)
  failOn(db, 'trash', 'DELETE')
  assert.throws(() => store.dropDataset(ds), /injected failure/)
  assert.deepEqual([count('revisions'), count('trash')], [1, 1], 'all or nothing')
  db.exec('DROP TRIGGER fail_trash_delete')
  store.dropDataset(ds)
  assert.deepEqual([count('revisions'), count('trash')], [0, 0])
})

test('an API token is written in one statement, with its type limits, origin and role', { skip: SQLITE_ONLY }, () => {
  const { db, admin, pid } = fresh()
  failOn(db, 'api_tokens', 'UPDATE') // a follow-up UPDATE could leave a token without its limits
  const { token } = admin.createToken({ projectId: pid, label: 'site', permissions: ['content:read'], types: { read: ['*', 'handbook'], write: ['contact'] }, origin: { kind: 'user', id: 'u1' } as never, role: 'viewer' })
  assert.deepEqual(token.types, { read: ['*', 'handbook'], write: ['contact'] })
  assert.equal(token.role, 'viewer')
  assert.deepEqual((token as unknown as { origin: unknown }).origin, { kind: 'user', id: 'u1' })
  const plain = admin.createToken({ projectId: pid, label: 'custom', permissions: ['content:read', 'content:write'], role: null }).token
  assert.equal(plain.role ?? null, null)
  assert.deepEqual(plain.permissions, ['content:read', 'content:write'])
})

// ------------------------------------------------------------------------------------------------ S3 (TES-469)
test('the S3 storage remembers a bounded number of existing keys, least recently used out first', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'separe-s3-known-'))
  try {
    const s = new S3BlobStorage({ bucket: 'media', region: 'eu-central-1', accessKeyId: 'AK', secretAccessKey: 'SK' }, join(dir, 'cache'), { knownLimit: 2 })
    const asked: string[] = []
    s.s3 = { exists: async (key: string) => { asked.push(key); return true } } as unknown as S3BlobStorage['s3']
    for (const k of ['a', 'b', 'a', 'c']) assert.equal(await s.existsAsync(k), true) // "a" used again, so "b" is the oldest
    assert.deepEqual(asked, ['a', 'b', 'c'])
    for (const k of ['a', 'c']) await s.existsAsync(k)
    assert.deepEqual(asked, ['a', 'b', 'c'], 'a and c are still known')
    await s.existsAsync('b')
    assert.deepEqual(asked, ['a', 'b', 'c', 'b'], 'b was forgotten and asked again')
    assert.equal(new S3BlobStorage({ bucket: 'media', region: 'eu-central-1', accessKeyId: 'AK', secretAccessKey: 'SK' }, join(dir, 'cache2')).knownLimit, 50_000)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

// ------------------------------------------------------------------------------------------------ core (TES-470)
test('agent attributes: dotted paths never reach the prototype', () => {
  assert.deepEqual(mergeAttributes({ seo: { title: 'A' } }, { 'seo.description': 'B', title: 'T' }), { seo: { title: 'A', description: 'B' }, title: 'T' })
  for (const path of ['__proto__.polluted', 'seo.__proto__.polluted', 'constructor.prototype.polluted', 'a.prototype']) {
    assert.throws(() => mergeAttributes({}, { [path]: 'yes' }), (e: any) => e.code === 'invalid_path' && !!e.hint, path)
  }
  assert.equal(({} as Record<string, unknown>).polluted, undefined)
  // An inherited property (toString) is not an own object to walk into: a fresh object takes its place.
  assert.deepEqual(mergeAttributes({}, { 'toString.x': 1 }), { toString: { x: 1 } })
})

test('snapshots: a target that is not a string answers 400 with a hint, never 500', async () => {
  const h = await securityHarness()
  try {
    for (const target of [5, {}, ['local'], true, '']) {
      const r = await h.call('POST', `/v1/projects/${h.pid}/snapshots`, { body: { target, label: 'x' } })
      assert.equal(r.status, 400, `${JSON.stringify(target)}: ${r.text}`)
      assert.equal(r.json.error.code, 'bad_request')
      assert.match(r.json.error.hint, /local/)
    }
    const restore = await h.call('POST', `/v1/projects/${h.pid}/snapshots/none/restore`, { body: { target: { $ne: 1 } } })
    assert.equal(restore.status, 400)
    assert.equal((await h.call('POST', `/v1/projects/${h.pid}/snapshots`, { body: { target: null, label: 'default target' } })).status, 201, 'null is the server disk')
  } finally { h.cleanup() }
})

test('query_too_deep: the hint says how to write the query, not a budget setting', async () => {
  const h = await securityHarness()
  try {
    const deep = await h.call('GET', `/p/${h.pid}/v1/data/query/production?query=${encodeURIComponent('('.repeat(100) + '1' + ')'.repeat(100))}`, { anonymous: true })
    assert.equal(deep.status, 422)
    assert.equal(deep.json.error.code, 'query_too_deep')
    assert.doesNotMatch(deep.json.error.hint, /SEPARE_QUERY_BUDGET/)
    assert.match(deep.json.error.hint, /64 levels/)
    const big = await h.call('GET', `/p/${h.pid}/v1/data/query/production?query=${encodeURIComponent('*{"a": *{"b": *{"c": *}}}')}`, { anonymous: true })
    if (big.status === 422) assert.match(big.json.error.hint, /SEPARE_QUERY_BUDGET/)
  } finally { h.cleanup() }
})
