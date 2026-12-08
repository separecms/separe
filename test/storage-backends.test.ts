// P (TES-013): storage backends. The dialect, migration parity and config tests always run. The store contract suite
// runs on SQLite always and on Postgres when SEPARE_TEST_PG_URL is set; the S3 tests need SEPARE_TEST_S3_URL
// (http://KEY:SECRET@host:port/bucket, path style). Local run: CONTRIBUTING.md § Tests and database engines.
// The whole server suite also runs on Postgres / S3: npm run test:pg (test/engines.ts).
import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import sharp from 'sharp'
import { translate, splitStatements } from '../src/store/postgres/dialect.ts'
import { openPostgres, redactUrl, type PgDatabase } from '../src/store/postgres/db.ts'
import { migrationNames, migrationsDir } from '../src/store/migrations.ts'
import { openDatabase } from '../src/store/sqlite/db.ts'
import { AdminStore } from '../src/store/sqlite/admin-store.ts'
import { SqliteContentStore } from '../src/store/sqlite/content-store.ts'
import { describeS3, parseS3Url, formatS3Url, type S3BlobConfig } from '../src/store/backend-config.ts'
import { databaseUrlFromEnv, s3ConfigFromEnv } from '../src/config.ts'
import { migrateDatabase, migrateMedia } from '../src/store/migrate.ts'
import { S3BlobStorage } from '../src/media/s3-blobs.ts'
import { S3Target } from '../src/dataops/targets/s3.ts'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import type { Dataset, PreparedWrite } from '../src/store/types.ts'
import type { Doc } from '../src/query/index.ts'
import { PG_URL as PG, POSTGRES_ONLY } from './engines.ts'

const S3 = process.env.SEPARE_TEST_S3_URL
const tmp = mkdtempSync(join(tmpdir(), 'separe-storage-'))
const pgDbs: PgDatabase[] = []
after(() => {
  for (const db of pgDbs) { try { if (db.schema) db.exec(`DROP SCHEMA IF EXISTS "${db.schema}" CASCADE`); db.close() } catch { /* closed */ } }
  rmSync(tmp, { recursive: true, force: true })
})

// ---------------------------------------------------------------- dialect (always)

test('dialect: placeholders, INSERT OR IGNORE / REPLACE, LIKE, aliases, scalar MIN/MAX, PRAGMA', () => {
  const pk = (t: string) => (t === 'revisions' ? ['dataset_id', 'document_id', 'rev'] : undefined)
  assert.deepEqual(translate("SELECT * FROM t WHERE a = ? AND b = 'what?' AND c = ?"), { sql: "SELECT * FROM t WHERE a = $1 AND b = 'what?' AND c = $2", params: 2 })
  assert.equal(translate('SELECT 1 FROM t WHERE (? IS NULL OR a = ?)').sql, 'SELECT 1 FROM t WHERE ($1::text IS NULL OR a = $2)')
  assert.equal(translate('INSERT OR IGNORE INTO m (k, v) VALUES (?, ?)').sql, 'INSERT INTO m (k, v) VALUES ($1, $2) ON CONFLICT DO NOTHING')
  assert.equal(translate('INSERT OR IGNORE INTO m (k) VALUES (?) RETURNING k').sql, 'INSERT INTO m (k) VALUES ($1) ON CONFLICT DO NOTHING RETURNING k')
  assert.equal(translate('INSERT OR REPLACE INTO revisions (dataset_id,document_id,rev,author) VALUES (?,?,?,?)', pk).sql,
    'INSERT INTO revisions (dataset_id,document_id,rev,author) VALUES ($1,$2,$3,$4) ON CONFLICT (dataset_id, document_id, rev) DO UPDATE SET author = excluded.author')
  assert.throws(() => translate('INSERT OR REPLACE INTO nokey (a) VALUES (?)', pk), /no primary key/)
  assert.equal(translate("SELECT 1 WHERE a LIKE ? ESCAPE '\\' AND b NOT LIKE 'x%'").sql, "SELECT 1 WHERE a ILIKE $1 ESCAPE '\\' AND b NOT ILIKE 'x%'")
  assert.equal(translate('SELECT structure IS NULL AS isDefault, n AS count FROM t').sql, 'SELECT structure IS NULL AS "isDefault", n AS count FROM t')
  assert.equal(translate('SELECT MAX(a, b), MIN(c), IFNULL(d, 0) FROM t').sql, 'SELECT GREATEST(a, b), MIN(c), COALESCE(d, 0) FROM t')
  assert.equal(translate('BEGIN IMMEDIATE').sql, 'BEGIN; SELECT pg_advisory_xact_lock(7413002, hashtext(COALESCE(current_schema(), \'public\')))')
  assert.equal(translate('BEGIN DEFERRED').sql, 'BEGIN')
  assert.equal(translate('PRAGMA foreign_keys = ON').sql, null)
  // Upserts: bare references to the target row are qualified (Postgres calls them ambiguous).
  assert.equal(translate('INSERT INTO p (id, edits, at) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET edits = edits + 1, at = excluded.at WHERE edits < 10').sql,
    'INSERT INTO p (id, edits, at) VALUES ($1, $2, $3) ON CONFLICT (id) DO UPDATE SET edits = p.edits + 1, at = excluded.at WHERE p.edits < 10')
  // Subqueries in FROM get an alias (Postgres 14 and 15 require one); aliased ones stay as they are.
  assert.equal(translate("SELECT a FROM (SELECT a, ROW_NUMBER() OVER (ORDER BY b) AS n FROM t WHERE c LIKE 'x(%') WHERE n > ?").sql,
    "SELECT a FROM (SELECT a, ROW_NUMBER() OVER (ORDER BY b) AS n FROM t WHERE c ILIKE 'x(%') AS _sub1 WHERE n > $1")
  assert.equal(translate('SELECT * FROM (SELECT 1) s').sql, 'SELECT * FROM (SELECT 1) s')
    assert.deepEqual(splitStatements("CREATE TABLE a (x TEXT DEFAULT ';'); -- c;\nINSERT INTO a VALUES ('1;2');"), ["CREATE TABLE a (x TEXT DEFAULT ';')", "INSERT INTO a VALUES ('1;2')"])
})

test('both engines have the same migration files (a schema change is written for SQLite and for Postgres)', () => {
  const sqlite = migrationNames(migrationsDir('sqlite')), postgres = migrationNames(migrationsDir('postgres'))
  assert.equal(sqlite[0], '000_baseline.sql')
  assert.deepEqual(postgres, sqlite, 'Every migration needs a file of the same name in src/store/sqlite/migrations and src/store/postgres/migrations (docs/self-hosting/storage.md#schema-changes)')
})

test('backend config: postgres URL, S3 settings, no secrets in descriptions', () => {
  assert.equal(databaseUrlFromEnv({}), undefined)
  assert.equal(databaseUrlFromEnv({ SEPARE_DATABASE_URL: 'postgres://u:p@h/db' }), 'postgres://u:p@h/db')
  assert.equal(databaseUrlFromEnv({ SEPARE_DATABASE_URL: 'sqlite:data/separe.db' }), undefined)
  assert.throws(() => databaseUrlFromEnv({ SEPARE_DATABASE_URL: 'mysql://h/db' }), (e: any) => e.code === 'database_url_invalid' && !!e.hint)
  assert.equal(redactUrl('postgres://user:s3cret@db.example:5432/separe'), 'postgres://user:***@db.example:5432/separe')
  assert.equal(s3ConfigFromEnv({}), undefined)
  const cfg = s3ConfigFromEnv({ SEPARE_S3_URL: 's3://AKID:very%2Fsecret@fsn1.your-objectstorage.com/media?prefix=site/&pathStyle=1' })!
  assert.equal(cfg.forcePathStyle, true)
  assert.equal(cfg.secretAccessKey, 'very/secret')
  assert.equal(cfg.endpoint, 'https://fsn1.your-objectstorage.com')
  assert.equal(describeS3(cfg), 's3://media/site/ at fsn1.your-objectstorage.com')
  const storage = new S3BlobStorage(cfg, join(tmp, 'cfg-cache'))
  assert.ok(!JSON.stringify(storage.cfg).includes('very-secret'), 'the storage config it exposes has no secret')
  assert.throws(() => migrateDatabase({ from: join(tmp, 'none.db'), to: 'postgres://x/y' }), (e: any) => e.code === 'not_found')
})

test('SEPARE_S3_URL: every form parses; bad URLs fail with s3_url_invalid and a hint', () => {
  // AWS: no host (the region picks the endpoint), or the AWS endpoint (the region comes from it).
  const aws = parseS3Url('s3://AK:S%2B1@/media?region=eu-central-1', {})
  assert.deepEqual([aws.endpoint, aws.region, aws.bucket, aws.secretAccessKey], [undefined, 'eu-central-1', 'media', 'S+1'])
  const aws2 = parseS3Url('s3://AK:S@s3.eu-west-1.amazonaws.com/media', {})
  assert.deepEqual([aws2.endpoint, aws2.region], [undefined, 'eu-west-1'])
  // MinIO on plain HTTP, the prefix in the path, the cache and bucket creation.
  const minio = parseS3Url('s3+http://minio:minio%40123@minio:9000/separe/site/a?createBucket=1&cacheMb=256&pathStyle=0', {})
  assert.deepEqual([minio.endpoint, minio.prefix, minio.createBucket, minio.cacheMb, minio.forcePathStyle, minio.secretAccessKey], ['http://minio:9000', 'site/a/', true, 256, false, 'minio@123'])
  const r2 = parseS3Url('s3://AK:S@acct.r2.cloudflarestorage.com/media?region=auto&sessionToken=tok', {})
  assert.deepEqual([r2.endpoint, r2.region, r2.sessionToken], ['https://acct.r2.cloudflarestorage.com', 'auto', 'tok'])
  // Credentials from AWS_* when the URL has none.
  assert.equal(parseS3Url('s3:///media?region=us-east-1', { AWS_ACCESS_KEY_ID: 'A', AWS_SECRET_ACCESS_KEY: 'B' }).accessKeyId, 'A')
  // formatS3Url round-trips.
  const back = parseS3Url(formatS3Url({ endpoint: 'http://localhost:9000', bucket: 'media', accessKeyId: 'a/b', secretAccessKey: 'c:d@e', prefix: 'p/', forcePathStyle: true, createBucket: true }), {})
  assert.deepEqual([back.endpoint, back.accessKeyId, back.secretAccessKey, back.prefix, back.forcePathStyle, back.createBucket], ['http://localhost:9000', 'a/b', 'c:d@e', 'p/', true, true])
  for (const [url, re] of [
    ['https://AK:S@h.example/media', /not an S3 URL scheme/], ['s3://AK:S@h.example/', /bucket is missing/], ['s3://AK:S@h.example/Bad_Bucket', /not a valid bucket/],
    ['s3://h.example/media', /credentials are missing/], ['s3://AK:S@h.example/media?bucket=x', /unknown parameter/], ['s3://AK:S@h.example/media?pathStyle=maybe', /pathStyle/],
    ['s3+http://AK:S@s3.amazonaws.com/media', /HTTPS/], ['not a url', /not a URL/],
  ] as const) assert.throws(() => parseS3Url(url, {}), (e: any) => e.code === 's3_url_invalid' && re.test(e.message) && !!e.hint, url)
  assert.throws(() => s3ConfigFromEnv({ SEPARE_S3_URL: 's3://AK:S@h/x' }), (e: any) => e.code === 's3_url_invalid' && !e.message.includes('S@'))
})

// ---------------------------------------------------------------- store contract (SQLite always, Postgres when configured)

const backends: { name: string; skip: string | false; open: () => DatabaseSync; reopen: (db: DatabaseSync) => DatabaseSync }[] = [
  { name: 'sqlite', skip: false, open: () => openDatabase(join(tmp, 'contract.db')), reopen: () => openDatabase(join(tmp, 'contract.db')) },
  {
  name: 'postgres', skip: POSTGRES_ONLY,
  open: () => { const db = openPostgres(PG!, { schema: 'contract_*' }); pgDbs.push(db); return db as unknown as DatabaseSync },
  reopen: (db) => { const r = openPostgres(PG!, { schema: (db as unknown as PgDatabase).schema }); pgDbs.push(r); return r as unknown as DatabaseSync },
  },
]

const doc = (id: string, rev: string, extra: Record<string, unknown> = {}): Doc => ({ _id: id, _type: 'post', _rev: rev, _createdAt: '2026-01-01T00:00:00Z', _updatedAt: '2026-01-01T00:00:00Z', ...extra }) as Doc
const write = (tx: string, upserts: Doc[], deletes: string[] = [], extra: Partial<PreparedWrite> = {}): PreparedWrite => ({
  transactionId: tx, author: 'usr_test', upserts, deletes, validation: new Map(), mutations: [{ tx }], kinds: new Map(), schemaVersion: 1, ...extra,
})

for (const b of backends) {
  describe(`store contract (${b.name})`, { skip: b.skip }, () => {
    const db = b.open()
    const admin = new AdminStore(db)
    const store = new SqliteContentStore(db)
    const project = admin.createProject({ name: 'Contract', datasets: [{ name: 'production', visibility: 'public' }, { name: 'staging', visibility: 'private' }] })
    const ds = admin.dataset(project.id, 'production') as Dataset
    const staging = admin.dataset(project.id, 'staging') as Dataset

    test('admin store: users (case-insensitive email), projects, datasets, tokens', () => {
      const u = admin.createUser({ email: 'Owner@Example.com', name: 'Owner', passwordHash: 'x' })
      assert.equal(admin.userByEmail('owner@EXAMPLE.com')?.id, u.id)
      assert.throws(() => admin.createUser({ email: 'owner@example.com' }), 'the unique email holds')
      assert.deepEqual(admin.datasets(project.id).map((d) => d.name).sort(), ['production', 'staging'])
      const { token, secret } = admin.createToken({ projectId: project.id, label: 't', permissions: ['content:read'] })
      assert.equal(admin.tokenBySecret(secret)?.id, token.id)
      assert.equal(admin.project(project.id)?.settings.defaultDataset, 'production')
    })

    test('content store: commit, load, generation, history, revision, transactions', () => {
      const g0 = store.generation(ds)
      store.commit(ds, write('tx1', [doc('a', 'r1', { title: 'One' }), doc('drafts.a', 'r1d')]))
      assert.ok(store.generation(ds) > g0)
      assert.equal(store.load(ds).get('a')?.title, 'One')
      store.commit(ds, write('tx2', [doc('a', 'r2', { title: 'Two' })], [], { kinds: new Map([['a', 'publish']]) }))
      store.commit(ds, write('tx3', [], ['drafts.a'], { kinds: new Map([['drafts.a', 'delete']]) }))
      assert.ok(store.hasTransaction(ds, 'tx2') && !store.hasTransaction(ds, 'nope'))
      const h = store.history(ds, 'a', 10)
      assert.ok(h.some((r) => r.rev === 'r2' && r.kind === 'publish') && h.some((r) => r.deleted), JSON.stringify(h))
      assert.equal(store.revision(ds, 'a', 'r1')?.title, 'One')
      // A fresh store reads what was committed (not only the in-memory snapshot).
      const fresh = new SqliteContentStore(db)
      assert.deepEqual([...fresh.load(ds).keys()].sort(), ['a'])
    })

    test('atomic writes: a throwing outbox rolls back the rows, the outbox rows and the memory snapshot', () => {
      const before = store.load(ds).get('a')
      assert.throws(() => store.commit(ds, write('tx-bad', [doc('a', 'r-bad', { title: 'Bad' }), doc('b', 'rb')], [], {
        inTransaction: () => {
          assert.equal((db as any).isTransaction, true)
          db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('outbox-probe', 'x')
          throw new Error('outbox failed')
        },
      })), /outbox failed/)
      assert.equal(store.load(ds).get('a'), before)
      assert.equal(store.load(ds).has('b'), false)
      const fresh = new SqliteContentStore(db)
      assert.equal(fresh.load(ds).get('a')?._rev, 'r2')
      assert.equal(fresh.hasTransaction(ds, 'tx-bad'), false)
      assert.equal(db.prepare('SELECT value FROM meta WHERE key = ?').get('outbox-probe'), undefined)
    })

    test('nested savepoints commit with the outer transaction, roll back on their own', () => {
      store.commit(ds, write('tx-nest', [doc('c', 'rc')], [], {
        inTransaction: () => {
          db.exec('SAVEPOINT p1'); db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('kept', '1'); db.exec('RELEASE p1')
          db.exec('SAVEPOINT p2'); db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('dropped', '1'); db.exec('ROLLBACK TO p2'); db.exec('RELEASE p2')
          assert.equal((db as any).isTransaction, true)
        },
      }))
      assert.equal((db as any).isTransaction, false)
      assert.ok(db.prepare('SELECT 1 AS one FROM meta WHERE key = ?').get('kept'))
      assert.equal(db.prepare('SELECT 1 AS one FROM meta WHERE key = ?').get('dropped'), undefined)
    })

    test('validation issues, purge, copy and drop dataset', () => {
      store.setValidation(ds, [{ id: 'c', schemaVersion: 2, result: { valid: false, errors: [{ path: 'title', code: 'required', message: 'Required' }], warnings: [] } as any }])
      assert.deepEqual(store.issues(ds).map((i) => [i.id, i.errors]), [['c', 1]])
      store.purgeHistory(ds, ['a', 'drafts.a'])
      assert.equal(store.history(ds, 'a', 10).length, 0)
      assert.match(String((db.prepare('SELECT mutations FROM transactions WHERE dataset_id = ? AND id = ?').get(ds.id, 'tx1') as any).mutations), /redacted/)
      store.copyDataset(ds, staging)
      assert.deepEqual([...store.load(staging).keys()].sort(), [...store.load(ds).keys()].sort())
      store.dropDataset(staging)
    })

    test('SQLite semantics the stores rely on: OR IGNORE / OR REPLACE, SUM of comparisons, LIKE, NOCASE role names, numbers', () => {
      db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)').run('k', '1')
      assert.equal(db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)').run('k', '2').changes, 0)
      db.prepare('INSERT OR REPLACE INTO asset_uploads (dataset_id, asset_id, author, created_at) VALUES (?, ?, ?, ?)').run(ds.id, 'image-1', 'a', 't1')
      db.prepare('INSERT OR REPLACE INTO asset_uploads (dataset_id, asset_id, author, created_at) VALUES (?, ?, ?, ?)').run(ds.id, 'image-1', 'b', 't2')
      assert.deepEqual({ ...db.prepare('SELECT author, created_at FROM asset_uploads WHERE asset_id = ?').get('image-1') }, { author: 'b', created_at: 't2' })
      const sums = db.prepare("SELECT COUNT(*) AS n, SUM(key = 'k') AS k, SUM(key LIKE 'K%') AS like_k FROM meta").get() as any
      assert.equal(typeof sums.n, 'number')
      assert.equal(sums.k, 1)
      assert.ok(sums.like_k >= 1, 'LIKE is case-insensitive')
      const now = new Date().toISOString()
      db.prepare('INSERT INTO roles (id, project_id, name, permissions, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('rol_1', project.id, 'Copy Editor', '[]', now, now)
      assert.equal((db.prepare('SELECT id FROM roles WHERE project_id = ? AND name = ?').get(project.id, 'copy editor') as any)?.id, 'rol_1')
      assert.throws(() => db.prepare('INSERT INTO roles (id, project_id, name, permissions, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('rol_2', project.id, 'COPY EDITOR', '[]', now, now))
      const big = 1_767_225_600_000 // ms timestamps fit (BIGINT on Postgres)
      db.prepare("INSERT INTO firewall_bans (scope, ip, reason, auto, created_at, expires_at) VALUES ('*', ?, 'test', ?, ?, ?)").run('10.0.0.1', 1, now, String(big))
      const ban = db.prepare('SELECT auto, expires_at FROM firewall_bans WHERE ip = ?').get('10.0.0.1') as any
      assert.equal(ban.auto, 1)
    })

    test('BEGIN IMMEDIATE serializes writers across connections (scheduler leases)', { skip: b.name !== 'postgres' && 'SQLite locks the file itself' }, () => {
      const other = b.reopen(db) as unknown as PgDatabase
      // TES-285: BEGIN and its write lock ride with the transaction's first statement, so the lock is taken (or
      // waited for) there, before anything of the transaction runs.
      db.exec('BEGIN IMMEDIATE'); db.prepare('SELECT 1 AS one').get()
      try {
        other.exec("SET lock_timeout = '300ms'")
        other.exec('BEGIN IMMEDIATE')
        assert.throws(() => other.prepare('SELECT 1 AS one').get(), /lock timeout/i, 'a second writer waits for the first')
        other.exec('ROLLBACK')
        assert.equal((other as any).isTransaction, false, 'the failed BEGIN left no transaction behind')
      } finally { db.exec('ROLLBACK') }
      other.exec('BEGIN IMMEDIATE'); other.prepare('SELECT 1 AS one').get(); other.exec('COMMIT')
    })

    test('data survives a reopen (migrations are not re-applied)', () => {
      const again = b.reopen(db)
      assert.equal(new AdminStore(again).project(project.id)?.name, 'Contract')
      assert.ok(new SqliteContentStore(again).load(ds).has('a'))
    })
  })
}

// ---------------------------------------------------------------- storage move (Postgres)

test('storage move: SQLite → Postgres copies every table, verifies counts, refuses a non-empty target', { skip: POSTGRES_ONLY }, () => {
  const dir = join(tmp, 'migrate-src')
  const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test', databaseUrl: undefined, s3: undefined }))
  const p = app.admin.createProject({ name: 'Migrated', datasets: [{ name: 'production', visibility: 'public' }] })
  const ds = app.admin.dataset(p.id, 'production')!
  app.store.commit(ds, write('m1', [doc('x', 'r1', { title: 'X' }), doc('y', 'r1')]))
  app.admin.createUser({ email: 'm@example.com', name: 'M' })
  const schema = `migrate_${Math.random().toString(36).slice(2, 10)}`
  const dry = migrateDatabase({ from: `sqlite:${join(dir, 'separe.db')}`, to: PG!, schema, dryRun: true })
  assert.equal(dry.dryRun, true)
  assert.ok(dry.tables.find((t) => t.table === 'documents')!.source === 2)
  const r = migrateDatabase({ from: `sqlite:${join(dir, 'separe.db')}`, to: PG!, schema })
  assert.equal(r.ok, true)
  assert.ok(r.tables.every((t) => t.source === t.target), JSON.stringify(r.tables.filter((t) => t.source !== t.target)))
  if (new URL(PG!).password) assert.ok(r.to.includes(':***@'), 'the password is redacted in the report')
  assert.throws(() => migrateDatabase({ from: `sqlite:${join(dir, 'separe.db')}`, to: PG!, schema }), (e: any) => e.code === 'target_not_empty' && !!e.hint)
  const pgApp = new App(loadConfig({ dataDir: join(tmp, 'migrate-dst'), publicUrl: 'http://cms.test', databaseUrl: PG, databaseSchema: schema }))
  assert.equal(pgApp.database, 'postgres')
  assert.deepEqual(pgApp.store.load(pgApp.admin.dataset(p.id, 'production')!).get('x'), app.store.load(ds).get('x'))
  assert.equal(pgApp.admin.userByEmail('m@example.com')?.name, 'M')
  const pg = openPostgres(PG!, { schema }); pgDbs.push(pg)
})

// ---------------------------------------------------------------- S3 (MinIO, R2, …)

function s3FromUrl(url: string, prefix: string): S3BlobConfig {
  const u = new URL(url)
  return { endpoint: `${u.protocol}//${u.host}`, bucket: u.pathname.replace(/^\/+|\/+$/g, ''), accessKeyId: decodeURIComponent(u.username), secretAccessKey: decodeURIComponent(u.password), region: 'us-east-1', forcePathStyle: true, prefix }
}

describe('S3 blob storage', { skip: !S3 && 'SEPARE_TEST_S3_URL not set' }, () => {
  const prefix = `test-${Math.random().toString(36).slice(2, 10)}`
  const cfg = S3 ? s3FromUrl(S3, prefix) : (undefined as unknown as S3BlobConfig)

  test('bucket exists (created if missing)', async () => {
    const t = new S3Target({ endpoint: cfg.endpoint, bucket: cfg.bucket, region: cfg.region, forcePathStyle: true }, cfg)
    const r = await t.request('PUT', '', { okStatuses: [409] }); await r.body?.cancel()
  })

  test('sync and async operations, the local read-through cache, list, delete', async () => {
    const s = new S3BlobStorage(cfg, join(tmp, 's3-cache'))
    s.put('p1/images/aa.png', new Uint8Array([1, 2, 3]))
    assert.equal(s.exists('p1/images/aa.png'), true)
    assert.equal(s.exists('p1/images/missing.png'), false)
    await s.putAsync('p1/files/bb.pdf', new Uint8Array([4, 5]))
    assert.equal(await s.existsAsync('p1/files/bb.pdf'), true)
    // A second instance has an empty cache: reads download from the bucket.
    const other = new S3BlobStorage(cfg, join(tmp, 's3-cache-2'))
    const p = await other.localPath('p1/images/aa.png')
    assert.ok(p && existsSync(p))
    assert.equal(existsSync(other.path('p1/files/bb.pdf')), true, 'sync path() downloads too')
    assert.equal(await other.localPath('p1/images/nope.png'), null)
    assert.equal(existsSync(other.path('p1/images/nope.png')), false, 'a missing blob gives a path that does not exist')
    assert.deepEqual((await s.list('p1/')).map((o) => o.key).sort(), ['p1/files/bb.pdf', 'p1/images/aa.png'])
    s.delete('p1/images/aa.png')
    await s.deleteAsync('p1/files/bb.pdf')
    assert.equal(await other.s3.exists('p1/images/aa.png'), false)
    assert.deepEqual(await s.list('p1/'), [])
    s.close(); other.close()
  })

  test('errors never contain the secret', async () => {
    const bad = new S3BlobStorage({ ...cfg, secretAccessKey: 'definitely-wrong-secret-123' }, join(tmp, 's3-bad'))
    await assert.rejects(bad.putAsync('p1/x.png', new Uint8Array([1])), (e: any) => !String(e.message).includes('definitely-wrong-secret-123') && !JSON.stringify(e).includes('definitely-wrong-secret-123'))
    assert.throws(() => bad.put('p1/x.png', new Uint8Array([1])), (e: any) => !String(e.message).includes('definitely-wrong-secret-123'))
    bad.close()
  })

  test('hosted app on S3: upload, delivery with transforms and Range, delete removes the object', async () => {
    const dir = join(tmp, 's3-app')
    const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test', s3: { ...cfg, prefix: `${prefix}-app` } }))
    const http = createHttpApp(app)
    const p = app.admin.createProject({ name: 'S3', datasets: [{ name: 'production', visibility: 'public' }] })
    const { secret } = app.createAgentToken(p.id, 'admin', null, ['admin'])
    const png = await sharp({ create: { width: 40, height: 20, channels: 3, background: '#0af' } }).png().toBuffer()
    const up = await http.request(`http://cms.test/p/${p.id}/v1/assets/images/production?filename=blue.png`, { method: 'POST', headers: { authorization: `Bearer ${secret}`, 'content-type': 'image/png' }, body: png })
    assert.equal(up.status, 201)
    const asset = (await up.json()).document
    const objects = await (app.blobs as S3BlobStorage).list(`${p.id}/`)
    assert.deepEqual(objects.map((o) => o.key), [`${p.id}/${asset.path}`])
    // Delivery reads through the cache: clear it first so the original comes from the bucket.
    rmSync(join(dir, 'cache', 'blobs'), { recursive: true, force: true })
    const path = new URL(asset.url).pathname
    const orig = await http.request(`http://cms.test${path}`)
    assert.equal(orig.status, 200)
    assert.equal(Buffer.from(await orig.arrayBuffer()).length, png.length)
    const t = await http.request(`http://cms.test${path}?w=10&fm=webp`)
    assert.equal(t.headers.get('content-type'), 'image/webp')
    const range = await http.request(`http://cms.test${path}`, { headers: { range: 'bytes=0-3' } })
    assert.equal(range.status, 206)
    const del = await http.request(`http://cms.test/p/${p.id}/v1/assets/production/${asset._id}`, { method: 'DELETE', headers: { authorization: `Bearer ${secret}` } })
    assert.equal(del.status, 200)
    assert.deepEqual(await (app.blobs as S3BlobStorage).list(`${p.id}/`), [])
    assert.equal((await http.request(`http://cms.test${path}`)).status, 404)
  })

  test('storage move media: local → S3 with a dry run and verification', async () => {
    const dir = join(tmp, 'media-src')
    mkdirSync(join(dir, 'p1', 'images'), { recursive: true })
    writeFileSync(join(dir, 'p1', 'images', 'a.png'), 'a')
    writeFileSync(join(dir, 'p1', 'images', 'b.png'), 'bb')
    writeFileSync(join(dir, 'p1', 'images', 'c.png.tmp'), 'partial')
    const target = { ...cfg, prefix: `${prefix}-media` }
    const dry = await migrateMedia({ from: `local:${dir}`, s3: target, cacheDir: join(tmp, 'media-cache'), dryRun: true })
    assert.deepEqual([dry.files, dry.uploaded, dry.existing], [2, 0, 0])
    const r = await migrateMedia({ from: `local:${dir}`, s3: target, cacheDir: join(tmp, 'media-cache') })
    assert.deepEqual([r.uploaded, r.verified, r.ok], [2, 2, true])
    const again = await migrateMedia({ from: `local:${dir}`, s3: target, cacheDir: join(tmp, 'media-cache') })
    assert.deepEqual([again.uploaded, again.existing], [0, 2], 'only missing objects are uploaded')
  })
})

// ---------------------------------------------------------------- agent path: GET /v1/instance/storage, MCP get_instance_status { part: "storage" }

test('storage status: REST and MCP for instance admins, denied to project tokens and members, no secrets', async () => {
  const { securityHarness } = await import('./security-helpers.ts')
  const h = await securityHarness()
  try {
    const r = await h.call('GET', '/v1/instance/storage')
    assert.equal(r.status, 200, r.text)
    assert.ok(['sqlite', 'postgres'].includes(r.json.database.kind))
    assert.equal(r.json.database.reachable, true)
    assert.ok(r.json.database.migrationsApplied > 0)
    assert.ok(['local', 's3'].includes(r.json.media.kind))
    assert.ok(!/secret|password/i.test(JSON.stringify(r.json).replace(/"hint":"[^"]*"/, '')), 'no credentials in the status')
    const health = await h.call('GET', '/healthz', { anonymous: true })
    assert.equal(health.json.database, r.json.database.kind)
    // Denied: anonymous, project admin tokens, project members.
    assert.equal((await h.call('GET', '/v1/instance/storage', { anonymous: true })).status, 401)
    const projectAdmin = await h.token(['admin'])
    assert.ok([401, 403].includes((await h.call('GET', '/v1/instance/storage', { token: projectAdmin })).status), 'a project token is not an instance admin')
    const member = await h.member('storage-member@sec.test', 'admin')
    assert.equal((await h.call('GET', '/v1/instance/storage', { cookie: member.cookie, csrf: member.csrf })).status, 403)
    // MCP: listed and callable for an instance admin's personal agent token only.
    const pat = (await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'storage agent' } })).json.secret as string
    const rpc = async (token: string, method: string, params?: unknown) => (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method, params } })).json
    const tool = (await rpc(pat, 'tools/list')).result.tools.find((t: any) => t.name === 'get_instance_status')
    assert.ok(tool && tool.annotations.readOnlyHint === true && tool.annotations.destructiveHint === false && tool.description.length > 80)
    const called = await rpc(pat, 'tools/call', { name: 'get_instance_status', arguments: { part: 'storage' } })
    assert.ok(!called.result.isError, JSON.stringify(called.result))
    assert.equal(JSON.parse(called.result.content[0].text).storage.database.kind, r.json.database.kind)
    assert.ok(!(await rpc(projectAdmin, 'tools/list')).result.tools.some((t: any) => t.name === 'get_instance_status'))
    const denied = await rpc(projectAdmin, 'tools/call', { name: 'get_instance_status', arguments: { part: 'storage' } })
    assert.ok(denied.error || denied.result?.isError)
  } finally { h.cleanup() }
})
