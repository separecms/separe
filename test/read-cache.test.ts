// WS-X: the admin read cache (src/store/read-cache.ts) and the statements a request costs. Runs on SQLite and, with
// SEPARE_DATABASE_URL, on Postgres (where every statement is a network round trip of the event loop).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { DatabaseSync, StatementSync } from 'node:sqlite'
import { securityHarness } from './security-helpers.ts'
import { PgDatabase } from '../src/store/postgres/db.ts'
import { readCache, TRACKED_COLUMNS, TRACKED_TABLES } from '../src/store/read-cache.ts'
import { readFileSync } from 'node:fs'
import { migrationNames } from '../src/store/migrations.ts'
import { sessionClock } from '../src/auth/sessions.ts'
import { sha256 } from '../src/lib/ids.ts'
import { tx } from '../src/store/sqlite/db.ts'

const h = await securityHarness()
after(() => h.cleanup())
const db = h.app.admin.db as any
const pg: PgDatabase | null = db.dialect === 'postgres' ? db : null

/** Blocking statements run by `fn` (Postgres: round trips; SQLite: statement executions, the cache's own PRAGMA excluded). */
async function statements(fn: () => Promise<unknown>): Promise<number> {
  if (pg) {
    const before = pg.stats.roundTrips
    await fn()
    return pg.stats.roundTrips - before
  }
  let n = 0
  const S = StatementSync.prototype as any
  const orig: Record<string, any> = {}
  for (const m of ['get', 'all', 'run', 'iterate']) {
    orig[m] = S[m]
    S[m] = function (...a: unknown[]) { if (this.sourceSQL !== 'PRAGMA data_version') n++; return orig[m].apply(this, a) }
  }
  try { await fn() } finally { for (const m of Object.keys(orig)) S[m] = orig[m] }
  return n
}

/** Another connection to the same database (another process: the CLI, a second server during a deploy). */
function otherConnection(): { run(sql: string, ...p: unknown[]): void; close(): void } {
  if (pg) {
    const o = new PgDatabase(pg.url, { schema: pg.schema })
    return { run: (sql, ...p) => { o.prepare(sql).run(...p) }, close: () => o.close() }
  }
  const o = new DatabaseSync(join(h.dir, 'separe.db'))
  return { run: (sql, ...p) => { o.prepare(sql).run(...(p as any[])) }, close: () => o.close() }
}

async function eventually(check: () => Promise<boolean>, ms = 3000) {
  const end = Date.now() + ms
  while (Date.now() < end) { if (await check()) return true; await new Promise((r) => setTimeout(r, 20)) }
  return check()
}

const schema = { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] }] }
assert.equal((await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: schema })).status, 200)
const write = await h.token(['content:read', 'content:write', 'content:publish'])
const read = await h.token(['content:read'])
assert.equal((await h.call('POST', `/p/${h.pid}/v1/data/mutate/production`, { token: write, body: { mutations: [{ create: { _id: 'p1', _type: 'post', title: 'One', slug: { current: 'one' } } }] } })).status, 200)
const query = `/p/${h.pid}/v1/data/query/production?query=${encodeURIComponent('*[_type == "post"][0]{title}')}`

test('a repeated delivery query runs no SQL (anonymous, token, session)', async () => {
  for (const opts of [{ anonymous: true }, { token: read }, {}]) {
    // Twice: a token's first use stamps last_used_at, which drops the token's own entry (TES-680).
    for (let i = 0; i < 2; i++) assert.equal((await h.call('GET', query, opts)).status, 200)
    assert.equal(await statements(() => h.call('GET', query, opts)), 0, JSON.stringify(Object.keys(opts)))
  }
  assert.equal(await statements(() => h.call('GET', `/p/${h.pid}/v1/data/doc/production/p1`, { anonymous: true })), 0)
})

test('a publish is a handful of round trips, not one per document', async () => {
  const docs = Array.from({ length: 20 }, (_, i) => ({ create: { _id: `bulk-${i}`, _type: 'post', title: `Bulk ${i}`, slug: { current: `bulk-${i}` } } }))
  const n = await statements(() => h.call('POST', `/p/${h.pid}/v1/data/mutate/production`, { token: write, body: { mutations: docs } }))
  // BEGIN, one batch with every document and revision, COMMIT (one round trip since TES-285), plus the first lookups
  // of webhooks and automations (cached afterwards); was about 3 per document.
  if (pg) assert.ok(n <= 6, `${n} round trips for 20 documents`)
  else assert.ok(n <= 80, `${n} statements for 20 documents`) // SQLite runs the batch statement by statement (in process)
})

test('TES-288: commits of a project without routing make no route query after the first', async () => {
  const db = h.app.admin.db as any
  const prepare = db.prepare
  let routeQueries = 0
  db.prepare = function (sql: string) { if (/route_paths/.test(sql)) routeQueries++; return prepare.call(this, sql) }
  const publish = (i: number) => h.call('POST', `/p/${h.pid}/v1/data/mutate/production`, { token: write, body: { mutations: [{ createOrReplace: { _id: `rt-${i}`, _type: 'post', title: `R ${i}` } }] } })
  try {
    assert.equal((await publish(0)).status, 200)
    routeQueries = 0
    for (let i = 1; i <= 3; i++) assert.equal((await publish(i)).status, 200)
    assert.equal(routeQueries, 0, 'the "no route rows" answer is remembered')
    // A routes rebuild syncs (and forgets the answer); the next commit checks once, then remembers again.
    assert.equal((await h.call('POST', `/v1/projects/${h.pid}/routes/rebuild`)).status, 200)
    assert.equal((await publish(4)).status, 200)
    routeQueries = 0
    assert.equal((await publish(5)).status, 200)
    assert.equal(routeQueries, 0)
  } finally { db.prepare = prepare }
})

test('TES-507: a user by id is read once, and a change to the user is seen at once', async () => {
  const u = h.app.admin.createUser({ email: 'cached@sec.test', name: 'Before', status: 'active' })
  assert.equal(h.app.admin.userById(u.id)?.name, 'Before')
  assert.equal(await statements(async () => { for (let i = 0; i < 20; i++) h.app.admin.userById(u.id) }), 0, 'served from the read cache')
  h.app.admin.updateUser(u.id, { name: 'After' })
  assert.equal(h.app.admin.userById(u.id)?.name, 'After')
  // Another process changes or removes the user: seen on the next read (Postgres: as soon as its NOTIFY arrives).
  const other = otherConnection()
  try {
    other.run('UPDATE users SET name = ? WHERE id = ?', 'Elsewhere', u.id)
    assert.ok(await eventually(async () => h.app.admin.userById(u.id)?.name === 'Elsewhere'))
    other.run('DELETE FROM users WHERE id = ?', u.id)
    assert.ok(await eventually(async () => h.app.admin.userById(u.id) === undefined))
  } finally { other.close() }
})

test('TES-285: on Postgres a publish of one document waits for at most two round trips', { skip: !pg && 'Postgres only (SEPARE_DATABASE_URL)' }, async () => {
  const body = (i: number) => ({ mutations: [{ createOrReplace: { _id: `one-${i}`, _type: 'post', title: `One ${i}`, slug: { current: `one-${i}` } } }] })
  assert.equal((await h.call('POST', `/p/${h.pid}/v1/data/mutate/production`, { token: write, body: body(0) })).status, 200)
  // BEGIN, the write batch and COMMIT are one round trip; at most one more for a read inside the commit.
  const n = await statements(() => h.call('POST', `/p/${h.pid}/v1/data/mutate/production`, { token: write, body: body(1) }))
  assert.ok(n <= 2, `${n} round trips`)
})

test('revoking a token takes effect on the next request', async () => {
  const t = await h.token(['content:read'])
  assert.equal((await h.call('GET', query, { token: t })).status, 200)
  const id = (await h.call('GET', `/v1/projects/${h.pid}/tokens`)).json.tokens.find((x: any) => t.startsWith(x.prefix)).id
  assert.equal((await h.call('DELETE', `/v1/projects/${h.pid}/tokens/${id}`)).status, 200)
  assert.equal((await h.call('GET', query, { token: t })).status, 401)
})

test('a token deleted by another connection stops working', async () => {
  const t = await h.token(['content:read'])
  assert.equal((await h.call('GET', query, { token: t })).status, 200)
  const other = otherConnection()
  try { other.run('DELETE FROM api_tokens WHERE token_prefix = ?', t.slice(0, 12)) } finally { other.close() }
  // SQLite: PRAGMA data_version sees the other connection's commit at once. Postgres: NOTIFY arrives asynchronously.
  assert.ok(await eventually(async () => (await h.call('GET', query, { token: t })).status === 401), 'token still accepted')
})

test('signing out ends the session at once', async () => {
  const s = await h.login('owner@sec.test', 'owner-password-1')
  assert.equal((await h.call('GET', '/v1/auth/me', { cookie: s.cookie })).status, 200)
  assert.equal((await h.call('POST', '/v1/auth/logout', { cookie: s.cookie, csrf: s.csrf })).status, 200)
  assert.equal((await h.call('GET', '/v1/auth/me', { cookie: s.cookie })).status, 401)
})

test('project changes are seen immediately; cached objects are frozen', async () => {
  const before = h.app.admin.project(h.pid)!
  assert.ok(Object.isFrozen(before) && Object.isFrozen(before.settings))
  assert.throws(() => { (before as any).name = 'x' })
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { name: 'Renamed' } })).status, 200)
  assert.equal(h.app.admin.project(h.pid)!.name, 'Renamed')
  const other = otherConnection()
  try { other.run('UPDATE projects SET name = ? WHERE id = ?', 'From elsewhere', h.pid) } finally { other.close() }
  assert.ok(await eventually(async () => h.app.admin.project(h.pid)!.name === 'From elsewhere'))
})

test('a rolled-back write does not leave stale entries', () => {
  const name = h.app.admin.project(h.pid)!.name
  db.exec('BEGIN IMMEDIATE')
  db.prepare('UPDATE projects SET name = ? WHERE id = ?').run('Uncommitted', h.pid)
  assert.equal(h.app.admin.project(h.pid)!.name, 'Uncommitted') // the transaction sees its own write
  db.exec('ROLLBACK')
  assert.equal(h.app.admin.project(h.pid)!.name, name)
})

test('rows read inside a clean transaction are cached; misses for unknown secrets are not', () => {
  const cache = readCache(db)
  h.app.admin.project(h.pid)
  const size = cache.size
  for (let i = 0; i < 50; i++) assert.equal(h.app.admin.tokenBySecret(`tsk_unknown_${i}`), undefined)
  assert.equal(cache.size, size)
})

test('every cached table notifies on Postgres (the triggers of the baseline and the migrations match TRACKED_TABLES and TRACKED_COLUMNS)', () => {
  const dir = join(import.meta.dirname, '../src/store/postgres/migrations')
  const sql = migrationNames(dir).map((f) => readFileSync(join(dir, f), 'utf8')).join('\n')
  // The last definition of each table's trigger counts (a migration drops and recreates one). 037 renamed every
  // tessera_changes trigger to separe_changes in place, so both names count.
  const triggers = new Map([...sql.matchAll(/CREATE TRIGGER (?:tessera|separe)_changes AFTER ([^;]*?) ON (\w+) FOR EACH STATEMENT/g)].map((m) => [m[2], m[1]]))
  assert.deepEqual([...triggers.keys()].sort(), [...TRACKED_TABLES].sort())
  for (const [table, events] of triggers) {
    const cols = /UPDATE OF ([\w, ]+?) OR TRUNCATE/.exec(events)?.[1].split(',').map((c) => c.trim())
    const want = TRACKED_COLUMNS[table]
    if (!want) assert.match(events, /\bUPDATE OR\b/, `${table}: every UPDATE notifies`)
    else if (want.length) assert.deepEqual(cols, want, `${table}: the trigger's columns are TRACKED_COLUMNS`)
    else assert.doesNotMatch(events, /UPDATE/, `${table}: no UPDATE notifies`)
  }
})

test('TES-720: on Postgres the change triggers, their function and the channel are named separe_changes', { skip: !pg && 'Postgres only (SEPARE_DATABASE_URL)' }, () => {
  const rows = db.prepare(`SELECT c.relname AS t, tg.tgname AS name, p.proname AS fn FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid
    JOIN pg_proc p ON p.oid = tg.tgfoid WHERE NOT tg.tgisinternal AND c.relnamespace = current_schema()::regnamespace AND p.proname LIKE '%notify_change'`).all() as { t: string; name: string; fn: string }[]
  assert.deepEqual(rows.map((r) => r.t).sort(), [...TRACKED_TABLES].sort())
  assert.ok(rows.every((r) => r.name === 'separe_changes' && r.fn === 'separe_notify_change'), JSON.stringify(rows.filter((r) => r.name !== 'separe_changes' || r.fn !== 'separe_notify_change')))
  assert.match(String((db.prepare("SELECT prosrc FROM pg_proc WHERE proname = 'separe_notify_change' AND pronamespace = current_schema()::regnamespace").get() as { prosrc: string }).prosrc), /pg_notify\('separe_changes'/)
  assert.equal(db.prepare("SELECT count(*)::int AS n FROM pg_proc WHERE proname = 'tessera_notify_change' AND pronamespace = current_schema()::regnamespace").get().n, 0)
})

test('TES-680: the token tables track every column but last_used_at (a new column drops the cache too)', () => {
  const columns = (t: string): string[] => pg
    ? (db.prepare('SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ? ORDER BY ordinal_position').all(t) as { name: string }[]).map((r) => r.name)
    : (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((r) => r.name)
  for (const t of ['api_tokens', 'personal_tokens', 'organization_tokens', 'oauth_grants', 'oauth_clients']) {
    assert.deepEqual([...TRACKED_COLUMNS[t]].sort(), columns(t).filter((c) => c !== 'last_used_at').sort(), t)
  }
})

test('TES-680: a token\'s last-used stamp drops only that token\'s entries; a real change to a token is seen at once', async () => {
  const owner = h.app.admin.userByEmail('owner@sec.test')!
  const t = await h.token(['content:read'])
  const id = h.app.admin.tokens(h.pid).find((x) => t.startsWith(x.prefix))!.id
  assert.equal(h.app.admin.tokens(h.pid).find((x) => x.id === id)!.lastUsedAt, null)
  const warm = () => { h.app.admin.project(h.pid); h.app.admin.userById(owner.id); h.app.admin.datasets(h.pid) }
  warm()
  assert.equal(await statements(async () => warm()), 0)
  // The first use stamps last_used_at: the project, the user and the datasets stay cached.
  assert.equal((await h.call('GET', query, { token: t })).status, 200)
  if (pg) await new Promise((r) => setTimeout(r, 300)) // a NOTIFY would have arrived by now
  assert.equal(await statements(async () => warm()), 0, 'the stamp left the other entries cached')
  // The token list shows the new time (its entry was dropped), and the next request does not stamp again.
  assert.ok(h.app.admin.tokens(h.pid).find((x) => x.id === id)!.lastUsedAt)
  assert.equal((await h.call('GET', query, { token: t })).status, 200)
  assert.equal(await statements(() => h.call('GET', query, { token: t })), 0)
  // The stamps of the other token tables do not drop the cache either.
  for (const table of ['personal_tokens', 'organization_tokens', 'oauth_grants', 'oauth_clients', 'api_tokens']) db.prepare(`UPDATE ${table} SET last_used_at = ?`).run(new Date().toISOString())
  if (pg) await new Promise((r) => setTimeout(r, 300))
  assert.equal(await statements(async () => warm()), 0, 'last_used_at of a token table is no cached column')
  // A real change still drops the cache: the narrowed type scope applies to the next request.
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}/tokens/${id}`, { body: { types: { read: ['post'], write: [] } } })).status, 200)
  assert.deepEqual(h.app.admin.tokenBySecret(t)!.types?.read, ['post'])
  // So does a change made by another process.
  const other = otherConnection()
  try { other.run('UPDATE api_tokens SET label = ? WHERE id = ?', 'Renamed elsewhere', id) } finally { other.close() }
  assert.ok(await eventually(async () => h.app.admin.tokens(h.pid).find((x) => x.id === id)!.label === 'Renamed elsewhere'))
})

const cookieHash = (cookie: string) => sha256(cookie.slice(cookie.indexOf('=') + 1))

test('TES-687: sessions track every column but last_seen_at and expires_at (a new column drops the cache too)', () => {
  const columns = pg
    ? (db.prepare('SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ? ORDER BY ordinal_position').all('sessions') as { name: string }[]).map((r) => r.name)
    : (db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[]).map((r) => r.name)
  assert.deepEqual([...TRACKED_COLUMNS.sessions].sort(), columns.filter((c) => c !== 'last_seen_at' && c !== 'expires_at').sort())
})

test('TES-687: a session\'s activity stamp drops only that session\'s entry; a revoked, signed-out or disabled session is refused at once', async () => {
  const owner = h.app.admin.userByEmail('owner@sec.test')!
  const m = await h.member('stamped@sec.test', 'editor')
  const hash = cookieHash(m.cookie)
  const me = (cookie = m.cookie) => h.call('GET', '/v1/auth/me', { cookie })
  const stored = () => (db.prepare('SELECT last_seen_at FROM sessions WHERE id_hash = ?').get(hash) as { last_seen_at: string }).last_seen_at
  const warm = () => { h.app.admin.project(h.pid); h.app.admin.userById(owner.id); h.app.admin.datasets(h.pid); h.app.admin.membership(h.pid, owner.id) }
  const real = sessionClock.now
  try {
    assert.equal((await me()).status, 200)
    const first = stored()
    warm()
    assert.equal(await statements(async () => warm()), 0)
    // An hour later (past the touch interval of the 12-hour idle window) the request moves last_seen_at: the project,
    // the user, the datasets and the membership stay cached.
    const t0 = Date.now()
    sessionClock.now = () => t0 + 60 * 60e3
    assert.equal((await me()).status, 200)
    assert.ok(await eventually(async () => stored() > first), 'the stamp was written')
    if (pg) await new Promise((r) => setTimeout(r, 300)) // a NOTIFY would have arrived by now
    assert.equal(await statements(async () => warm()), 0, 'the stamp left the other entries cached')
    // The session's own entry was dropped: the session shows the new time.
    assert.equal((await h.call('GET', '/v1/auth/session', { cookie: m.cookie })).json.session.lastSeenAt, new Date(t0 + 60 * 60e3).toISOString())

    // A stamp this process did not see (made by another server process on Postgres): the cached row says the session
    // ran out of its idle window, the stored row says it is alive. The row is read again before the session ends.
    db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id_hash = ?').run(new Date(t0 + 12 * 60 * 60e3).toISOString(), hash)
    sessionClock.now = () => t0 + 14 * 60 * 60e3
    assert.equal((await me()).status, 200, 'a touch made elsewhere keeps the session alive')

    // Signing out ends the session on the next request.
    assert.equal((await h.call('POST', '/v1/auth/logout', { cookie: m.cookie, csrf: m.csrf })).status, 200)
    assert.equal((await me()).status, 401)
  } finally { sessionClock.now = real }

  // Revoking a session (DELETE /v1/auth/sessions/:sid from another browser) ends it on the next request.
  const a = await h.login('stamped@sec.test', 'member-password-1')
  const b = await h.login('stamped@sec.test', 'member-password-1')
  assert.equal((await me(a.cookie)).status, 200)
  const sid = (await h.call('GET', '/v1/auth/sessions', { cookie: b.cookie })).json.sessions.find((x: any) => cookieHash(a.cookie).startsWith(x.id)).id
  assert.equal((await h.call('DELETE', `/v1/auth/sessions/${sid}`, { cookie: b.cookie, csrf: b.csrf })).status, 200)
  const revoked = await me(a.cookie)
  assert.equal(revoked.status, 401)
  assert.equal(revoked.json.error.code, 'session_revoked')

  // A session deleted by another connection (the CLI, a second server) stops working.
  assert.equal((await me(b.cookie)).status, 200)
  const other = otherConnection()
  try { other.run('DELETE FROM sessions WHERE id_hash = ?', cookieHash(b.cookie)) } finally { other.close() }
  assert.ok(await eventually(async () => (await me(b.cookie)).status === 401), 'session still accepted')

  // A disabled person is refused on the next request.
  const c = await h.login('stamped@sec.test', 'member-password-1')
  assert.equal((await me(c.cookie)).status, 200)
  h.app.admin.updateUser(m.user.id, { status: 'disabled' })
  assert.equal((await me(c.cookie)).status, 401)
})

test('a content source map is cached with the query result (TES-009)', async () => {
  const q = `${query}&resultSourceMap=true&perspective=drafts`
  const first = await h.call('GET', q, { token: read })
  assert.equal(first.status, 200)
  assert.ok(first.json.resultSourceMap)
  const before = h.app.content.queryCache.stats().hits
  const second = await h.call('GET', q, { token: read })
  assert.deepEqual(second.json.resultSourceMap, first.json.resultSourceMap)
  assert.equal(h.app.content.queryCache.stats().hits - before, 2, 'result and source map both from the cache')
  // A write drops both.
  assert.equal((await h.call('POST', `/p/${h.pid}/v1/data/mutate/production`, { token: write, body: { mutations: [{ patch: { id: 'p1', set: { title: 'Changed' } } }] } })).status, 200)
  const third = await h.call('GET', q, { token: read })
  assert.equal(third.json.result.title, 'Changed')
})

test('the form settings part of the schema cache: seen at once after a write, in a transaction, and for an object that changes', async () => {
  const app = h.app, pid = app.admin.createProject({ name: 'Form settings', datasets: [{ name: 'production', visibility: 'private' }] }).id
  app.schemas.save(pid, { types: [{ name: 'lead', type: 'document', visibility: 'private', form: { enabled: true, maxFileMb: 1 }, fields: [{ name: 'email', type: 'email' }] }] }, { via: 'code', author: 'test', force: true })
  const max = () => app.schemas.get(pid).get('lead')?.form?.maxFileMb
  const set = (n: number) => app.admin.updateProject(pid, { settings: { ...app.admin.project(pid)!.settings, forms: { lead: { maxFileMb: n } } } as never })
  assert.equal(max(), 1)
  set(2)
  assert.equal(max(), 2)
  assert.equal(app.schemas.get(pid), app.schemas.get(pid), 'and kept until the next write')
  assert.ok(Object.isFrozen(app.admin.project(pid)!.settings.forms))
  // In a transaction that changed the project every read is a new object; after it is rolled back the old one holds.
  assert.throws(() => tx(db, () => { set(3); assert.equal(max(), 3); set(4); assert.equal(max(), 4); throw new Error('undo') }), /undo/)
  assert.equal(max(), 2)
  // A settings object somebody may still change is never remembered.
  const project = app.admin.project.bind(app.admin)
  const loose = structuredClone(app.admin.project(pid)!)
  app.admin.project = ((id: string) => (id === pid ? loose : project(id))) as never
  try {
    assert.equal(max(), 2);
    (loose.settings.forms as any).lead.maxFileMb = 7
    assert.equal(max(), 7)
  } finally { delete (app.admin as any).project }
  assert.equal(max(), 2)
})
