// TES-763: 102_knowledge_build_removed, run as the migration runner runs it (as written on SQLite, its twin on Postgres),
// on what a server with the knowledge module left: entries of the type knowledgeEntry the stored schema does not name,
// the module's settings and switches, the Knowledge bases widget, the build and issue tables and the state of issue
// tasks. The entries stay private documents of a type in the schema, restricted to the admins in a project with
// restricted documents; everything else of the module goes, and a second run changes nothing.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { ENGINE, migrationSql } from './engines.ts'

const h = await securityHarness()
const { app, call, pid } = h
after(() => h.cleanup())
const P = `/p/${pid}/v1`
const M = `/v1/projects/${pid}`

const db = app.admin.db as unknown as { exec(s: string): void; prepare(s: string): { run(...a: unknown[]): unknown; get(...a: unknown[]): any; all(...a: unknown[]): any[] }; worker?: { call(m: string, a: unknown[]): unknown }; changed?(): void }
function migrate() {
  const sql = migrationSql(ENGINE, '102_knowledge_build_removed.sql')
  if (ENGINE === 'postgres') { db.worker!.call('exec', [sql]); db.changed?.() } else db.exec(sql)
}
const one = (sql: string, ...a: unknown[]) => db.prepare(sql).get(...a)
const json = (sql: string, ...a: unknown[]) => { const r = one(sql, ...a); return r ? JSON.parse(Object.values(r)[0] as string) : undefined }

const PAGE = { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }], perDocumentVisibility: true }
const ENTRY = { name: 'knowledgeEntry', type: 'document', visibility: 'private', tree: {}, fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] }

test('102_knowledge_build_removed: entries keep a private type, the module leaves nothing behind', async () => {
  // A server of an earlier release: entries written while the module added their type, then a schema without it.
  let r = await call('POST', `${M}/schema/deploy`, { body: { schema: { types: [PAGE, ENTRY] } } })
  assert.equal(r.status, 200, r.text)
  r = await call('POST', `${P}/data/mutate/production`, { body: { mutations: [
    { create: { _id: 'secret', _type: 'page', title: 'Secret' } }, { create: { _id: 'open', _type: 'page', title: 'Open' } },
    { create: { _id: 'returns', _type: 'knowledgeEntry', title: 'Returns', slug: { _type: 'slug', current: 'returns' } } },
    { create: { _id: 'drafts.refunds', _type: 'knowledgeEntry', title: 'Refunds', slug: { _type: 'slug', current: 'refunds' } } },
  ] } })
  assert.equal(r.status, 200, r.text)
  r = await call('PATCH', `${P}/access/production/secret`, { body: { restricted: true } })
  assert.equal(r.status, 200, r.text)
  r = await call('POST', `${M}/schema/deploy`, { body: { schema: { types: [PAGE] }, force: true } })
  assert.equal(r.status, 200, r.text)
  const before = app.admin.project(pid)!.schemaVersion
  assert.equal(app.schemas.get(pid).get('knowledgeEntry'), undefined)

  // The module's settings, switches, dashboard widget, tables and issue tasks.
  const settings = JSON.parse((one('SELECT settings FROM projects WHERE id = ?', pid) as { settings: string }).settings)
  settings.knowledge = { bases: [{ id: 'support', name: 'Support', dataset: 'production', sources: [] }] }
  settings.modules = { ...(settings.modules ?? {}), knowledge: true, notes: false }
  settings.dashboard = { sections: [{ key: 'a', widgets: [{ key: 'w1', widget: 'tasks', width: 6 }, { key: 'k', widget: 'knowledge', width: 12 }, { key: 'w2', widget: 'activity', width: 6 }] }, { key: 'b', title: 'Only knowledge', widgets: [{ key: 'k2', widget: 'knowledge', width: 6 }] }] }
  db.prepare('UPDATE projects SET settings = ? WHERE id = ?').run(JSON.stringify(settings), pid)
  const org = app.admin.project(pid)!.organizationId!
  db.prepare('UPDATE organizations SET settings = ? WHERE id = ?').run(JSON.stringify({ modules: { knowledge: false, feeds: true } }), org)
  app.admin.settings.set('instance.modules', { knowledge: true, notes: false })
  const owner = app.admin.userByEmail('owner@sec.test')!
  const now = new Date().toISOString()
  db.prepare('INSERT INTO inbox_state (user_id, project_id, item_id, snoozed_until, done_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(owner.id, pid, 'kissue:kis_1', null, now, now)
  db.prepare('INSERT INTO inbox_state (user_id, project_id, item_id, snoozed_until, done_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(owner.id, pid, 'review:production:open', null, now, now)
  db.prepare('INSERT INTO task_approvals (project_id, task_id, user_id, rule_id, comment, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(pid, 'kissue:kis_1', owner.id, null, null, now)
  db.exec('CREATE TABLE knowledge_builds (id TEXT PRIMARY KEY)')
  db.exec('CREATE TABLE knowledge_issues (id TEXT PRIMARY KEY)')

  migrate()

  // The type: in a new schema version, private, with the fields entries had; the schema is valid as it is.
  const schema = app.schemas.get(pid)
  assert.equal(app.admin.project(pid)!.schemaVersion, before + 1)
  assert.equal(schema.version, before + 1)
  const t = schema.get('knowledgeEntry')!
  assert.ok(t, 'the entry type is in the schema')
  assert.equal(t.visibility, 'private')
  assert.deepEqual(t.fields.map((f) => f.name).filter((n) => n !== 'parent' && n !== 'order'), ['title', 'slug', 'summary', 'tag', 'body', 'critical', 'citations', 'builtFrom', 'builtAt'])
  assert.deepEqual(schema.def.types.map((x) => x.name), ['page', 'knowledgeEntry'], 'appended after the types of the project')
  const version = json('SELECT changes FROM schema_versions WHERE project_id = ? AND version = ?', pid, before + 1)
  assert.deepEqual(version, [{ kind: 'type_added', path: 'knowledgeEntry', breaking: false }])
  assert.equal(one('SELECT author FROM schema_versions WHERE project_id = ? AND version = ?', pid, before + 1).author, 'system')
  r = await call('POST', `${M}/schema/deploy`, { body: { schema: schema.def, dryRun: true } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.changes.length, 0, 'the stored schema deploys again unchanged')

  // The entries: readable and editable by the owner, private to anyone else, restricted to the admins.
  r = await call('GET', `${P}/data/doc/production/returns`)
  assert.equal(r.status, 200, r.text)
  r = await call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ patch: { id: 'returns', set: { summary: 'How returns work' } } }] } })
  assert.equal(r.status, 200, r.text)
  r = await call('POST', `${P}/data/query/production`, { anonymous: true, body: { query: '*[_type == "knowledgeEntry"]._id', perspective: 'raw' } })
  assert.deepEqual(r.json.result ?? [], [], r.text)
  const restricted = db.prepare('SELECT doc_id FROM restricted_documents WHERE project_id = ? ORDER BY doc_id').all(pid).map((x: { doc_id: string }) => x.doc_id)
  assert.deepEqual(restricted, ['refunds', 'returns', 'secret'])

  // The module's leftovers are gone; what is not the module's stays, in order.
  const after = JSON.parse((one('SELECT settings FROM projects WHERE id = ?', pid) as { settings: string }).settings)
  assert.equal(after.knowledge, undefined)
  assert.deepEqual(after.modules, { notes: false })
  assert.deepEqual(after.dashboard.sections, [
    { key: 'a', widgets: [{ key: 'w1', widget: 'tasks', width: 6 }, { key: 'w2', widget: 'activity', width: 6 }] },
    { key: 'b', title: 'Only knowledge', widgets: [] },
  ])
  assert.deepEqual(json('SELECT settings FROM organizations WHERE id = ?', org), { modules: { feeds: true } })
  assert.deepEqual(app.admin.settings.get('instance.modules'), { notes: false })
  assert.deepEqual(db.prepare('SELECT item_id FROM inbox_state WHERE project_id = ?').all(pid).map((x: { item_id: string }) => x.item_id), ['review:production:open'])
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM task_approvals WHERE task_id LIKE 'kissue:%'").get().n, 0)
  for (const table of ['knowledge_builds', 'knowledge_issues']) assert.throws(() => db.prepare(`SELECT 1 FROM ${table}`).get(), `${table} is dropped`)

  // A dashboard with tabs loses the widget in every tab.
  const tabs = { tabs: [{ key: 'main', sections: [{ key: 's', widgets: [{ key: 'k', widget: 'knowledge', width: 12 }, { key: 'w', widget: 'tasks', width: 6 }] }] }, { key: 'more', title: 'More', sections: [{ key: 't', widgets: [{ key: 'x', widget: 'activity', width: 6 }] }] }] }
  db.prepare('UPDATE projects SET settings = ? WHERE id = ?').run(JSON.stringify({ ...after, dashboard: tabs }), pid)
  migrate()
  const tabbed = JSON.parse((one('SELECT settings FROM projects WHERE id = ?', pid) as { settings: string }).settings)
  assert.deepEqual(tabbed.dashboard.tabs, [{ key: 'main', sections: [{ key: 's', widgets: [{ key: 'w', widget: 'tasks', width: 6 }] }] }, tabs.tabs[1]])

  // Again: nothing changes (the type is in the schema; the restriction is there).
  assert.equal(app.admin.project(pid)!.schemaVersion, before + 1, 'no second schema version')
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM restricted_documents WHERE project_id = ?').get(pid).n, 3)
})
