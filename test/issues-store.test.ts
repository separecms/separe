// TES-739: the issues report of the content store (GET /data/issues reads it) on SQLite, and on Postgres
// (test/engines.ts; npm run test:pg): the documents with errors and those whose only problems are warnings about stray
// data, newest first, and on SQLite a plan that reads only the documents with issues (the partial indexes
// documents_invalid and documents_warned), never every document of the dataset. One WHERE with an OR of both kinds
// read every row: 10 ms a report at 50,000 documents with no issue at all.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { AdminStore } from '../src/store/sqlite/admin-store.ts'
import { SqliteContentStore, ISSUES_SQL } from '../src/store/sqlite/content-store.ts'
import type { PreparedWrite } from '../src/store/types.ts'
import type { ValidationIssue, ValidationResult } from '../src/schema/types.ts'
import type { Doc } from '../src/query/index.ts'
import { engines, closeEngines } from './engines.ts'

after(closeEngines)

const doc = (id: string, at: string): Doc => ({ _id: id, _type: 'post', _rev: `r-${id}`, _createdAt: at, _updatedAt: at }) as Doc
const issue = (code: string, level: 'error' | 'warning'): ValidationIssue => ({ path: 'x', code, level, message: code }) as ValidationIssue
const result = (errors: ValidationIssue[], warnings: ValidationIssue[]): ValidationResult => ({ valid: !errors.length, errors, warnings })

for (const engine of engines()) {
  const kind = engine.name
  test(`issues report: errors and stray-data warnings, newest first (${kind})`, { skip: engine.skip }, () => {
    const db: any = engine.open()
    const admin = new AdminStore(db)
    const p = admin.createProject({ name: 'P', datasets: [{ name: 'production', visibility: 'public' }, { name: 'staging', visibility: 'private' }] })
    const ds = admin.dataset(p.id, 'production')!, other = admin.dataset(p.id, 'staging')!
    const store = new SqliteContentStore(db)
    const at = (m: number) => `2026-01-01T00:${String(m).padStart(2, '0')}:00Z`
    const validation = new Map<string, ValidationResult>([
      ['err', result([issue('required', 'error')], [])],
      ['err-and-stray', result([issue('required', 'error')], [issue('unknown_field', 'warning')])],
      ['stray', result([], [issue('unknown_locale', 'warning')])],
      ['dup', result([], [issue('duplicate_key', 'warning')])],
      ['warn-only', result([], [issue('alt_text_missing', 'warning')])],
      ['clean', result([], [])],
    ])
    const ids = ['err', 'err-and-stray', 'stray', 'dup', 'warn-only', 'clean']
    const w: PreparedWrite = { transactionId: 't1', author: 'usr_a', upserts: ids.map((id, i) => doc(id, at(i))), deletes: [], validation, mutations: [], kinds: new Map(), schemaVersion: 1 }
    store.commit(ds, w)
    store.commit(other, { ...w, transactionId: 't2', upserts: [doc('elsewhere', at(9))], validation: new Map([['elsewhere', result([issue('required', 'error')], [])]]) })
    const rows = store.issues(ds)
    assert.deepEqual(rows.map((r) => r.id), ['dup', 'stray', 'err-and-stray', 'err'], 'once each, newest first; plain warnings and other datasets left out')
    assert.deepEqual(rows.map((r) => [r.errors, r.warnings]), [[0, 1], [0, 1], [1, 1], [1, 0]])
    assert.equal((rows[0].issues as ValidationIssue[])[0].code, 'duplicate_key')
    // The background validation pass changes the stored results: the report follows.
    store.setValidation(ds, [{ id: 'warn-only', schemaVersion: 2, result: result([issue('required', 'error')], []) }, { id: 'err', schemaVersion: 2, result: result([], []) }])
    assert.deepEqual(store.issues(ds).map((r) => r.id).sort(), ['dup', 'err-and-stray', 'stray', 'warn-only'])
    if (kind === 'sqlite') {
      // The plan: each arm reads its partial index; a SEARCH by documents_base (every row of the dataset) or a SCAN is
      // the regression this test is for.
      const plan = (db.prepare(`EXPLAIN QUERY PLAN ${ISSUES_SQL}`).all(ds.id, ds.id) as { detail: string }[]).map((r) => r.detail).join(' | ')
      assert.match(plan, /USING INDEX documents_invalid \(dataset_id=\?\)/, plan)
      assert.match(plan, /USING INDEX documents_warned \(dataset_id=\?\)/, plan)
      assert.doesNotMatch(plan, /documents_base|SCAN documents/, plan)
    }
  })
}
