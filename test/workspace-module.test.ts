// TES-891: comments, discussions and notes are one module, workspace, with a switch for each part.
//   - migration 120, run as the migration runner runs it on the switches release 0.213 stored: a part is on afterwards
//     exactly where it was, for every combination at the server, the organization and the project;
//   - the module and the switches in it: while a part is off (by its own switch or by the module's, at any level) its routes
//     answer 404 module_disabled, its tools are gone and its jobs do not run; the other parts are untouched;
//   - who may switch: the same people as for any module.
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { ENGINE, migrationSql } from './engines.ts'
import { MODULE_INFO, moduleEnabled, moduleStates, onlyModules, setInstanceModules, setOrganizationModules, setProjectModules, type ModuleName } from '../src/modules.ts'
import { startNotesJobs } from '../src/notes/install.ts'

const h = await securityHarness()
const { app, call, pid } = h
const oid = app.admin.project(pid)!.organizationId!
let token = ''
before(async () => { token = await h.token(['admin']) })
after(() => { app.jobs.stopAll(); h.cleanup() })

const PARTS = ['comments', 'discussions', 'notes'] as const
type Part = (typeof PARTS)[number]
type Switches = Partial<Record<Part, boolean>>
const part = (p: Part) => `workspace.${p}` as ModuleName
const combos = (values: boolean[]): Switches[] => PARTS.reduce<Switches[]>((all, p) => all.flatMap((m) => [m, ...values.map((v) => ({ ...m, [p]: v }))]), [{}])

const db = app.admin.db as unknown as { exec(s: string): void; prepare(s: string): { run(...a: unknown[]): unknown; get(...a: unknown[]): any }; worker?: { call(m: string, a: unknown[]): unknown }; changed?(): void }
function migrate() {
  const sql = migrationSql(ENGINE, '120_one_workspace_module.sql')
  if (ENGINE === 'postgres') { db.worker!.call('exec', [sql]); db.changed?.() } else db.exec(sql)
}
const settingsOf = (table: 'projects' | 'organizations', id: string) => JSON.parse((db.prepare(`SELECT settings AS v FROM ${table} WHERE id = ?`).get(id) as { v: string }).v)
function store(table: 'projects' | 'organizations', id: string, modules: Record<string, boolean>) {
  const { modules: _m, ...rest } = settingsOf(table, id)
  db.prepare(`UPDATE ${table} SET settings = ? WHERE id = ?`).run(JSON.stringify(Object.keys(modules).length ? { ...rest, modules } : rest), id)
}
/** Is the part on in release 0.213: discussions on by default, a level below the server only turns off. */
const was = (p: Part, server: Switches | null, org: Switches, project: Switches) => (server?.[p] ?? p === 'discussions') && org[p] !== false && project[p] !== false

test(`120_one_workspace_module: each part is on exactly where it was, in every combination (${ENGINE})`, () => {
  // Every combination below one server state is the rule's test (switch-merge.test.ts); here the stored rows of a real server.
  const lower: Switches[] = [{}, { comments: false }, { discussions: false }, { notes: false }, { comments: false, notes: false }, { comments: false, discussions: false, notes: false }]
  for (const server of [null, ...combos([true, false])]) for (const org of lower) for (const project of [...lower, { notes: true }]) {
    if (server) app.admin.settings.set('instance.modules', { ...server, analytics: true }); else app.admin.settings.delete('instance.modules')
    store('organizations', oid, { ...org, firewall: false } as Record<string, boolean>)
    store('projects', pid, project as Record<string, boolean>)
    migrate()
    for (const p of PARTS) assert.equal(moduleEnabled(app, part(p), pid), was(p, server, org, project), `${p} at ${JSON.stringify([server, org, project])}`)
    for (const p of PARTS) assert.equal(moduleEnabled(app, part(p), undefined, oid), was(p, server, org, {}), `${p} in the organization at ${JSON.stringify([server, org])}`)
    for (const p of PARTS) assert.equal(moduleEnabled(app, part(p)), was(p, server, {}, {}), `${p} on the server at ${JSON.stringify(server)}`)
    assert.equal(settingsOf('organizations', oid).modules.firewall, false, 'another module\'s switch stays')
    for (const map of [app.admin.settings.get('instance.modules') ?? {}, settingsOf('organizations', oid).modules, settingsOf('projects', pid).modules ?? {}]) for (const p of PARTS) assert.ok(!Object.hasOwn(map as object, p), 'no former name is left')
  }
})

test('a fresh server is as it was: discussions on, comments and notes off', () => {
  reset()
  assert.deepEqual(moduleStates(app, pid).filter((m) => m.name.startsWith('workspace')).map((m) => [m.name, m.enabled, m.source, m.partOf]), [
    ['workspace', true, 'default', undefined], ['workspace.comments', false, 'default', 'workspace'], ['workspace.discussions', true, 'default', 'workspace'], ['workspace.notes', false, 'default', 'workspace']])
})

function reset() {
  setInstanceModules(app, {}, { replace: true })
  setOrganizationModules(app, oid, {}, { replace: true })
  app.admin.updateProject(pid, { settings: { modules: null } as never })
}
const ROUTE: Record<Part, string> = { comments: `/p/${pid}/v1/comments/production?documentId=x`, discussions: `/v1/projects/${pid}/discussions`, notes: `/p/${pid}/v1/notes/production` }
const TOOL: Record<Part, string> = { comments: 'add_comment', discussions: 'start_discussion', notes: 'write_note' }
const toolNames = async () => {
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  return (r.json.result.tools as { name: string }[]).map((t) => t.name)
}
/** The parts that serve: by their routes and their tools. */
async function serving(where: string): Promise<Part[]> {
  const tools = await toolNames()
  const out: Part[] = []
  for (const p of PARTS) {
    const r = await call('GET', ROUTE[p], { token })
    const off = r.status === 404 && r.json.error?.code === 'module_disabled'
    // The comment routes also serve the discussion of a note, so with only notes on the comment service itself refuses a document.
    assert.equal(tools.includes(TOOL[p]), moduleEnabled(app, part(p), pid), `${where}: the tools of ${p}`)
    if (moduleEnabled(app, part(p), pid)) { assert.ok(!off, `${where}: ${p} answers (${r.text})`); out.push(p) }
    else if (p !== 'comments' || !moduleEnabled(app, 'workspace.notes', pid)) assert.ok(off, `${where}: ${p} is gone (${r.status} ${r.text})`)
  }
  return out
}

test('each part has its own switch at each level, and the module\'s switch turns all of them off', async () => {
  for (const level of ['server', 'organization', 'project'] as const) {
    const set = (changes: Partial<Record<ModuleName, boolean | null>>) => {
      if (level === 'server') setInstanceModules(app, changes)
      else if (level === 'organization') setOrganizationModules(app, oid, changes)
      else setProjectModules(app, pid, changes)
    }
    for (const on of combos([true]).map((m) => PARTS.filter((p) => m[p]))) {
      reset()
      setInstanceModules(app, onlyModules(PARTS.map(part)), { replace: true })
      set(Object.fromEntries(PARTS.map((p) => [part(p), on.includes(p)])))
      assert.deepEqual(await serving(`${level} ${on}`), on, `${level}: ${on.join(', ') || 'none'}`)
      set({ workspace: false })
      assert.deepEqual(await serving(`${level} ${on}, module off`), [], `${level}: the module off`)
      for (const p of PARTS) assert.deepEqual([moduleStates(app, pid).find((m) => m.name === part(p))!.missing, moduleStates(app, pid).find((m) => m.name === part(p))!.source], ['workspace', level === 'server' ? 'instance' : level], 'the state says what turned it off')
      set({ workspace: null })
      if (level === 'server') set({ workspace: true })
      assert.deepEqual(await serving(`${level} ${on}, module on again`), on, `${level}: the same parts come back`)
    }
  }
  reset()
})

test('a part cannot be turned on below a level that keeps it, or the module, off', async () => {
  reset()
  setProjectModules(app, pid, { 'workspace.notes': true })
  assert.equal(moduleEnabled(app, 'workspace.notes', pid), false, 'the server has notes off')
  setInstanceModules(app, { 'workspace.notes': true })
  assert.equal(moduleEnabled(app, 'workspace.notes', pid), true)
  setOrganizationModules(app, oid, { workspace: false })
  setProjectModules(app, pid, { workspace: true })
  assert.equal(moduleEnabled(app, 'workspace.notes', pid), false, 'the organization has the module off')
  reset()
})

test('the answers say which switch is off, and what it is called now', async () => {
  reset()
  const off = (await call('GET', ROUTE.notes, { token })).json.error
  assert.deepEqual([off.code, off.details.module, off.details.requires], ['module_disabled', 'workspace.notes', undefined])
  assert.match(off.message, /Notes, a part of the Workspace module, is off/)
  assert.match(off.hint, /"workspace.notes": true/)
  setInstanceModules(app, { workspace: false, 'workspace.notes': true })
  const module = (await call('GET', ROUTE.notes, { token })).json.error
  assert.deepEqual([module.code, module.details.module, module.details.requires], ['module_disabled', 'workspace.notes', 'workspace'])
  assert.match(module.hint, /"workspace": true/)
  const old = await call('PATCH', '/v1/instance/modules', { body: { modules: { notes: true } } })
  assert.deepEqual([old.status, old.json.error.code], [400, 'not_a_module'])
  assert.match(old.json.error.hint, /switch workspace\.notes/)
  reset()
})

test('the jobs of notes run only while notes and the module are on', async () => {
  startNotesJobs(app)
  const runs = async () => { await app.jobs.runNow('note-reminders'); return app.jobs.list().find((j) => j.name === 'note-reminders')!.runs }
  reset()
  const start = await runs()
  assert.equal(await runs(), start, 'notes off: no run')
  setInstanceModules(app, { 'workspace.notes': true })
  assert.equal(await runs(), start + 1)
  setInstanceModules(app, { workspace: false })
  assert.equal(await runs(), start + 1, 'the module off: no run')
  reset()
})

test('who may switch a part: an instance admin for the server, a project admin for the project; an editor for neither', async () => {
  reset()
  const editor = await h.member('editor-workspace@sec.test', 'editor')
  const as = { cookie: editor.cookie, csrf: editor.csrf, body: { modules: { 'workspace.notes': true } } }
  assert.equal((await call('PATCH', '/v1/instance/modules', as)).status, 403)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/modules`, as)).status, 403)
  assert.equal((await call('PATCH', '/v1/instance/modules', { ...as, cookie: undefined, csrf: undefined, anonymous: true } as never)).status, 401)
  const ok = await call('PATCH', '/v1/instance/modules', { body: { modules: { 'workspace.notes': true } } })
  assert.equal(ok.status, 200, ok.text)
  assert.deepEqual(ok.json.stored, { 'workspace.notes': true })
  assert.deepEqual(ok.json.modules.filter((m: any) => m.partOf).map((m: any) => [m.name, m.title]), PARTS.map((p) => [part(p), MODULE_INFO[part(p)].title]))
  reset()
})
