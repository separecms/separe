// 0.55 review: SQLite migrations when several processes open the same new database at once (a server and a CLI
// command, or several server processes). Each migration takes the write lock and checks again whether it is applied,
// so every process starts; with a deferred BEGIN the losers failed with "table … already exists".
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { openDatabase } from '../src/store/sqlite/db.ts'
import { loadSquashes, migrationNames, migrationsDir } from '../src/store/migrations.ts'

const DB_MODULE = pathToFileURL(join(import.meta.dirname, '..', 'src', 'store', 'sqlite', 'db.ts')).href

function open(file: string): Promise<{ code: number | null; stderr: string }> {
  return new Promise((done) => {
    const script = `const { openDatabase } = await import(${JSON.stringify(DB_MODULE)}); openDatabase(${JSON.stringify(file)}).close()`
    const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script], { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    p.stderr.on('data', (d) => { stderr += d })
    p.on('exit', (code) => done({ code, stderr }))
  })
}

// A second index with the same definition only costs: every write maintains both and the planner uses one.
// audit_log once had two on (organization_id, ts DESC, id DESC).
test('no table has two indexes with the same definition', () => {
  const db = openDatabase(':memory:')
  const seen = new Map<string, string>()
  const duplicates: string[] = []
  for (const r of db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL").all() as { name: string; sql: string }[]) {
    const definition = r.sql.replace(/\s+/g, ' ').replace(/^CREATE (UNIQUE )?INDEX (IF NOT EXISTS )?\S+ /i, '$1').toLowerCase()
    if (seen.has(definition)) duplicates.push(`${r.name} = ${seen.get(definition)}`)
    else seen.set(definition, r.name)
  }
  db.close()
  assert.deepEqual(duplicates, [])
  assert.ok(seen.size > 50, 'the indexes were read')
})

// TES-469: audit_log keeps only the indexes a query uses (EXPLAIN on 200,000 events, SQLite and Postgres).
test('audit_log has exactly the indexes its queries use', () => {
  const db = openDatabase(':memory:')
  const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'audit_log' AND sql IS NOT NULL ORDER BY name").all() as { name: string }[]).map((r) => r.name)
  db.close()
  // TES-507: audit_bulk_documents serves the activity of one document: the events over several
  // documents, which no other index finds (EXPLAIN on 1,000,000 events with bench/explain.ts, SQLite and Postgres).
  assert.deepEqual(names, ['audit_actor', 'audit_behalf', 'audit_bulk_documents', 'audit_organization_ts', 'audit_project_ts', 'audit_request', 'audit_target', 'audit_ts']) // 0.121: audit_behalf (the person an agent acts for), audit_request (one row per request)
})

test('processes that open a new database at the same time all start, and every migration is applied once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'separe-migrate-'))
  try {
    const file = join(dir, 'separe.db')
    const results = await Promise.all(Array.from({ length: 4 }, () => open(file)))
    for (const r of results) assert.equal(r.code, 0, r.stderr.slice(-600))
    const db = new DatabaseSync(file, { readOnly: true })
    const applied = (db.prepare('SELECT name FROM _migrations_applied').all() as { name: string }[]).map((r) => r.name).sort()
    db.close()
    assert.deepEqual(applied, [...migrationNames(migrationsDir('sqlite')), ...loadSquashes(migrationsDir('sqlite')).map((s) => `squash:${s.version}`)].sort()) // the files, and the stamp of each squash
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
