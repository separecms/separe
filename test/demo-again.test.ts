// TES-922: `separe demo` on a data directory that has a demo: which projects are the demo's (never by a name alone), and
// the missing use-case projects are added without touching the ones that are here. The CLI's own output: cli-ux.test.ts.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { seededDemo } from './demo-seed.ts'
import { seedMissingUseCases } from '../src/cli/seed.ts'
import { DEMO_SITE, demoProjects } from '../src/cli/seed/made.ts'
import { USE_CASES } from '../src/cli/seed/use-cases/index.ts'
import { stmt } from '../src/store/sqlite/db.ts'

const { app, seeded, dir } = await seededDemo()
after(() => { app.admin.db.close(); rmSync(dir, { recursive: true, force: true }) })
app.plugins.detachedHooks = false // no share cards rendered after the test
const owner = app.admin.listUsers().find((u) => u.isInstanceAdmin)!
const keys = async () => (await demoProjects(app)).map((p) => p.key).sort()
const all = [DEMO_SITE, ...USE_CASES.map((u) => u.key)].sort()
/** Everything stored about a project that a second run could change. */
const state = (id: string) => JSON.stringify([app.project(id), app.schemas.get(id).def, app.admin.datasets(id).map((d) => [...app.store.load(d).values()]),
  stmt(app.admin.db, 'SELECT * FROM memberships WHERE project_id = ? ORDER BY user_id').all(id), stmt(app.admin.db, 'SELECT id, label FROM api_tokens WHERE project_id = ? ORDER BY id').all(id)])

test('the demo knows its projects by id: renamed ones stay the demo\'s, a person\'s own project of the same name never is', async () => {
  assert.deepEqual(await keys(), all)
  const own = ['Demo site', 'Company website', 'Team wiki'].map((name) => app.admin.createProject({ name, ownerId: owner.id }).id)
  app.admin.updateProject(seeded.useCases[0].projectId, { name: 'Our site' })
  assert.deepEqual(await keys(), all)
  assert.ok((await demoProjects(app)).every((p) => !own.includes(p.projectId)))
  assert.equal((await demoProjects(app)).find((p) => p.projectId === seeded.useCases[0].projectId)?.name, 'Our site')
})

test('only the missing project is made; what a person changed in the others stays', async () => {
  const gone = seeded.useCases.find((u) => u.key === 'careers')!
  app.admin.deleteProject(gone.projectId)
  assert.deepEqual(await keys(), all.filter((k) => k !== 'careers'))
  const ds = app.dataset(app.project(seeded.project.id))
  const { systemCtx } = await import('../src/dataops/core.ts')
  app.content.mutate(systemCtx(app, app.project(seeded.project.id), ds), [{ patch: { id: 'hello-world', set: { title: 'My own title' } } }] as never)
  const before = new Map(app.admin.listProjects().map((p) => [p.id, state(p.id)]))
  const made = await seedMissingUseCases(app, { demoSiteId: seeded.project.id, only: ['careers'] })
  assert.deepEqual(made.map((u) => u.key), ['careers'])
  assert.equal(app.project(made[0].projectId).organizationId, app.project(seeded.project.id).organizationId)
  for (const [id, was] of before) assert.equal(state(id), was, app.project(id).name)
  assert.equal(app.admin.listProjects().length, before.size + 1)
  assert.deepEqual(await keys(), all)
})

test('a demo made before the seed recorded its projects: by the seed\'s mark, and the names of the same run', async () => {
  const [late] = (await demoProjects(app)).filter((p) => p.key === 'careers')
  app.admin.settings.set('demo.projects', null)
  app.admin.updateProject(seeded.useCases[0].projectId, { name: USE_CASES[0].name })
  // Made by hand long after that run (the clock of a test cannot wait).
  const old = new Date(Date.now() - 86_400_000).toISOString()
  for (const id of [seeded.project.id, ...seeded.useCases.filter((u) => u.key !== 'careers').map((u) => u.projectId)]) stmt(app.admin.db, 'UPDATE projects SET created_at = ? WHERE id = ?').run(old, id)
  app.admin.updateProject(late.projectId, { name: 'Careers site' }) // also drops the cached list
  const found = await demoProjects(app)
  assert.deepEqual(found.map((p) => p.key).sort(), all.filter((k) => k !== 'careers'))
  assert.deepEqual(found.map((p) => p.projectId).sort(), [seeded.project.id, ...seeded.useCases.filter((u) => u.key !== 'careers').map((u) => u.projectId)].sort())
})
